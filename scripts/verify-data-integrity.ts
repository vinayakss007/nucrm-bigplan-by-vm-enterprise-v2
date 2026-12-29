#!/usr/bin/env npx tsx
/**
 * Data integrity verification (issue #674, #676)
 *
 * Answers three questions about live data that no unit test can:
 *   - are there orphaned rows pointing at records that no longer exist?
 *   - does any row reference data belonging to a DIFFERENT tenant?
 *   - is the audit_logs hash chain contiguous, or has it been tampered with?
 *
 * Exits non-zero on any violation OR on any check that could not be run, so it
 * is safe to wire into CI or a post-deploy gate. "Nothing found" and "nothing
 * looked at" are deliberately not the same answer here.
 *
 * Usage:
 *   npm run db:verify-integrity
 *   npm run db:verify-integrity -- --audit-table super_admin_audit_logs
 *   npm run db:verify-integrity -- --limit 500
 */
import {
  verifyReferentialIntegrity,
  verifyTenantBoundaries,
  verifyAuditChainIntegrity,
  type AuditChainResult,
} from '../lib/data-integrity';
import { getPool } from '../lib/db/pool';

function argValue(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx !== -1 ? process.argv[idx + 1] : fallback;
}

function heading(text: string): void {
  console.log(`\n${text}`);
  console.log('-'.repeat(text.length));
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL is required');
    process.exit(1);
  }

  const limit = Number(argValue('limit', '100'));
  const auditTable = argValue('audit-table', 'audit_logs')!;
  let failed = false;

  heading('Referential integrity');
  const ri = await verifyReferentialIntegrity(undefined, { limit });
  console.log(`relationships checked : ${ri.checked}`);
  console.log(`violations            : ${ri.violations.length}`);
  for (const v of ri.violations) {
    console.log(
      `  ! ${v.sourceTable}.${v.sourceColumn} -> ${v.targetTable}.${v.targetColumn}: ` +
        `${v.count} orphan(s), e.g. ${v.orphanedIds.slice(0, 3).join(', ')}`
    );
  }
  for (const e of ri.errors) console.log(`  ? could not check: ${e}`);
  if (!ri.clean) failed = true;

  heading('Tenant boundaries');
  const tb = await verifyTenantBoundaries();
  console.log(`checks run            : ${tb.checked}`);
  console.log(`violations            : ${tb.violations.length}`);
  for (const v of tb.violations) {
    console.log(
      `  ! ${v.table}.${v.foreignColumn} -> ${v.foreignTable}: ` +
        `cross-tenant rows ${v.crossTenantIds.slice(0, 3).join(', ')}`
    );
  }
  for (const e of tb.errors) console.log(`  ? could not check: ${e}`);
  if (!tb.clean) failed = true;

  heading(`Audit chain (${auditTable})`);
  // #4247: audit_logs is FORCE-RLS and chained *per tenant* (see
  // app/api/system/audit-verify/route.ts). A single unscoped walk sees zero rows
  // as the app role and reports a vacuously clean chain, while a single global
  // ordering would compare different tenants' hashes and cry tampering.
  const perTenant = auditTable === 'audit_logs';
  let tenantIds: string[] = [];
  if (perTenant) {
    const tenants = await getPool().query<{ id: string }>(`SELECT id::text AS id FROM tenants ORDER BY id`);
    tenantIds = tenants.rows.map((r) => r.id);
    if (tenantIds.length === 0) {
      console.log('  ? could not check: no tenants — an empty chain is not a valid chain');
      failed = true;
    }
  }

  const chains: Array<{ id: string; result: AuditChainResult }> = [];
  if (perTenant) {
    for (const id of tenantIds) {
      chains.push({
        id,
        result: await verifyAuditChainIntegrity({ tableName: auditTable, limit: 100_000, tenantId: id }),
      });
    }
  } else {
    chains.push({
      id: '(superadmin)',
      result: await verifyAuditChainIntegrity({ tableName: auditTable, limit: 100_000, superAdmin: true }),
    });
  }

  const totalRecords = chains.reduce((n, c) => n + c.result.totalRecords, 0);
  const checkedRecords = chains.reduce((n, c) => n + c.result.checkedRecords, 0);
  const tamperingDetected = chains.some((c) => c.result.tamperingDetected);
  console.log(`tenants verified      : ${perTenant ? tenantIds.length : 'n/a'}`);
  console.log(`records total         : ${totalRecords}`);
  console.log(`records walked        : ${checkedRecords}`);
  console.log(`tampering detected    : ${tamperingDetected}`);
  const historicalForks = chains.reduce((n, c) => n + c.result.historicalForks.length, 0);
  // #5184: forks from before uq_audit_logs_chain existed. Informational: they are
  // not rewritten, and they do not fail the run.
  console.log(`historical forks      : ${historicalForks} (pre-index race forks, known, not tampering)`);
  for (const { id, result } of chains) {
    for (const f of result.historicalForks.slice(0, 10)) {
      console.log(`  ~ [${id}] historical fork at record ${f.id} (previous_hash=${f.previousHash ?? 'NULL'})`);
    }
    for (const g of result.gaps.slice(0, 10)) {
      console.log(`  ! [${id}] break at record ${g.id} (previous_hash=${g.previousHash ?? 'NULL'})`);
    }
    if (result.gaps.length > 10) console.log(`  ... and ${result.gaps.length - 10} more for ${id}`);
    for (const e of result.errors) console.log(`  ? [${id}] could not check: ${e}`);
  }
  if (totalRecords === 0) {
    console.log('  ? could not check: zero audit records visible — refusing to call this clean');
    failed = true;
  }
  if (totalRecords > checkedRecords) {
    console.log(
      `  note: only the first ${checkedRecords} records were walked; ` +
        'raise --limit to cover the whole chain'
    );
  }
  if (chains.some((c) => !c.result.clean)) failed = true;

  console.log('');
  if (failed) {
    console.error('RESULT: problems found (or checks that could not be completed)');
    process.exit(1);
  }
  console.log('RESULT: clean');
}

main().catch((err: unknown) => {
  console.error('verify-data-integrity failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
