#!/usr/bin/env tsx
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Automated CRM migration driver (#migration).
 *
 * Takes a folder of CSV exports from any other CRM, works out which object each
 * file is (companies, contacts, leads, deals, tasks), and imports them in
 * dependency order through NuCRM's own import APIs, in chunks, with duplicate
 * handling and a verification report.
 *
 * Usage:
 *   npx tsx scripts/migrate-crm.ts --dir ./exports \
 *     --base-url http://localhost:3000 --api-key ak_live_...
 *   npx tsx scripts/migrate-crm.ts --dir ./exports --base-url ... \
 *     --cookie "nucrm_session=..." --csrf "<token>"
 *   ... --dry-run        only detect + map, import nothing
 *   ... --chunk 200      rows per request (default 200)
 *   ... --update         second pass: update existing records by natural key
 *
 * The CSVs are sent as-is: the server importers own the column alias maps, so
 * "First Name", "Company name", "Deal Name" etc. are understood there.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

type Entity = 'companies' | 'contacts' | 'leads' | 'deals' | 'tasks';

const ORDER: Entity[] = ['companies', 'contacts', 'leads', 'deals', 'tasks'];

interface Args {
  dir: string;
  baseUrl: string;
  apiKey?: string;
  cookie?: string;
  csrf?: string;
  dryRun: boolean;
  update: boolean;
  chunk: number;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dir = get('--dir') ?? './exports';
  const baseUrl = (get('--base-url') ?? 'http://localhost:3000').replace(/\/$/, '');
  return {
    dir,
    baseUrl,
    apiKey: get('--api-key'),
    cookie: get('--cookie'),
    csrf: get('--csrf'),
    dryRun: argv.includes('--dry-run'),
    update: argv.includes('--update'),
    chunk: Number(get('--chunk') ?? 200),
  };
}

/** Split a CSV into header + data lines (same simple model the importers use). */
function splitCsv(text: string): { header: string; rows: string[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  return { header: lines[0] ?? '', rows: lines.slice(1) };
}

function headersOf(header: string): string[] {
  return header.split(',').map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'));
}

/** Filename first, then the header vocabulary, decides the object. */
function detectEntity(file: string, headers: string[]): Entity | null {
  const name = file.toLowerCase();
  const has = (...cols: string[]) => cols.some((c) => headers.includes(c));

  if (/compan|account|organi[sz]/.test(name)) return 'companies';
  if (/contact|people|person/.test(name)) return 'contacts';
  if (/deal|opportunit|pipeline/.test(name)) return 'deals';
  if (/lead/.test(name)) return 'leads';
  if (/task|todo|to_do|activit/.test(name)) return 'tasks';

  if (has('domain', 'industry', 'annualrevenue', 'numberofemployees')) return 'companies';
  if (has('dealname', 'amount', 'closedate', 'dealstage')) return 'deals';
  if (has('leadstatus', 'leadsource')) return 'leads';
  if (has('duedate', 'deadline', 'task', 'subject') && !has('email')) return 'tasks';
  if (has('email', 'firstname', 'lastname')) return 'contacts';
  return null;
}

async function post(args: Args, entity: Entity, csv: string): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (args.apiKey) headers['Authorization'] = `Bearer ${args.apiKey}`;
  if (args.cookie) headers['Cookie'] = args.csrf ? `${args.cookie}; nucrm_csrf_token=${args.csrf}` : args.cookie;
  if (args.csrf) headers['x-csrf-token'] = args.csrf;

  const res = await fetch(`${args.baseUrl}/api/tenant/${entity}/import`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ csv, skipDuplicates: !args.update, updateExisting: args.update }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${entity} import answered ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return (body.results ?? body) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(args.dir)) {
    console.error(`No such directory: ${args.dir}`);
    process.exit(1);
  }
  if (!args.dryRun && !args.apiKey && !args.cookie) {
    console.error('Authentication required: pass --api-key or --cookie (with --csrf).');
    process.exit(1);
  }

  const files = readdirSync(args.dir).filter((f) => extname(f).toLowerCase() === '.csv');
  const found: Record<Entity, { file: string; header: string; rows: string[] }[]> = {
    companies: [], contacts: [], leads: [], deals: [], tasks: [],
  };
  const skippedFiles: string[] = [];

  for (const file of files) {
    const text = readFileSync(join(args.dir, file), 'utf8');
    const { header, rows } = splitCsv(text);
    const entity = detectEntity(file, headersOf(header));
    if (!entity || rows.length === 0) { skippedFiles.push(file); continue; }
    found[entity].push({ file, header, rows });
  }

  console.log(`Source: ${args.dir} (${files.length} CSV file(s))`);
  for (const entity of ORDER) {
    for (const f of found[entity]) console.log(`  ${entity.padEnd(10)} <- ${f.file} (${f.rows.length} rows)`);
  }
  if (skippedFiles.length) console.log(`  skipped   <- ${skippedFiles.join(', ')}`);
  if (args.dryRun) {
    console.log('\nDry run: nothing imported.');
    return;
  }

  const report: string[] = [`# CRM migration report`, '', `Run: ${new Date().toISOString()}`, `Source: ${args.dir}`, ''];
  let failures = 0;

  for (const entity of ORDER) {
    for (const { file, header, rows } of found[entity]) {
      let imported = 0, updated = 0, skipped = 0, failed = 0;
      const errors: string[] = [];
      for (let i = 0; i < rows.length; i += args.chunk) {
        const chunk = rows.slice(i, i + args.chunk);
        const csv = [header, ...chunk].join('\n');
        process.stdout.write(`${entity} ${file}: rows ${i + 1}-${i + chunk.length}/${rows.length} … `);
        try {
          const r = await post(args, entity, csv);
          imported += Number(r.imported ?? 0);
          updated += Number(r.updated ?? 0);
          skipped += Number(r.skipped ?? 0);
          errors.push(...((r.errors as string[] | undefined) ?? []));
          console.log(`imported ${r.imported ?? 0}, updated ${r.updated ?? 0}, skipped ${r.skipped ?? 0}`);
        } catch (err) {
          failed += chunk.length;
          console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      failures += failed;
      report.push(`## ${entity} — ${file}`, '', `- rows: ${rows.length}`, `- imported: ${imported}`, `- updated: ${updated}`, `- skipped: ${skipped}`, `- failed: ${failed}`);
      if (errors.length) report.push(`- errors (${errors.length}):`, ...errors.slice(0, 20).map((e) => `  - ${e}`));
      report.push('');
    }
  }

  const reportPath = join(args.dir, 'migration-report.md');
  writeFileSync(reportPath, report.join('\n'));
  console.log(`\nReport written to ${reportPath}`);
  console.log(failures === 0 ? 'ALL CHUNKS IMPORTED' : `${failures} row(s) failed`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
