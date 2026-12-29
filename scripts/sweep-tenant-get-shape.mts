#!/usr/bin/env npx tsx
/**
 * Tenant GET response-shape sweep (#5061, repeatable).
 *
 * Issue #5061 is the same class the super-admin sweep exists for, one level
 * down: tenant CRUD handlers return whole rows (`.returning()`, or a
 * `.select()` with no column list) and a row carries `tenantId` — an internal
 * identification key no tenant UI reads. Static greps find the candidates but
 * over-report (a strip applied at the assignment, a row projected before the
 * json call), so this sweep answers the only question that matters: what does
 * the running app actually put on the wire?
 *
 * It mints a real session the same way `sweep-superadmin-get.mts` does — an
 * HS256 JWT over {sub} signed with JWT_SECRET, stored as its SHA-256, row
 * deleted after the run — because a random token hashes to a matching row but
 * fails signature verification, and every probe would then answer 401 while
 * claiming to be green. The account is a super-admin whose `lastTenantId`
 * names a workspace, so `requireAuth` answers as that tenant's admin.
 *
 * Usage:
 *   E2E_BASE_URL=http://127.0.0.1:3001 npx tsx scripts/sweep-tenant-get-shape.mts
 *   npx tsx scripts/sweep-tenant-get-shape.mts --only meetings --json
 *   npx tsx scripts/sweep-tenant-get-shape.mts --fail-on-leak   # gate: exit 1
 *
 * Exit: 1 on any 5xx; with --fail-on-leak also 1 when a response carries a
 * `tenantId`/`tenant_id` key anywhere in its JSON.
 *
 * SAFETY: GET only. It never POSTs/PUTs/PATCHes, so it cannot mutate a tenant,
 * and a dynamic route is probed with a real id taken from its list endpoint
 * (falling back to a random uuid, reported as `id=random`, which still
 * exercises the route's error path but asserts nothing about data).
 */
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import pg from 'pg';
import { pgSslConfig } from '../lib/db/ssl-config';

const API_ROOT = 'app/api/tenant';
const BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://127.0.0.1:3001';
const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? (args[onlyIdx + 1] ?? '') : '';
const asJson = args.includes('--json');
const failOnLeak = args.includes('--fail-on-leak');

/** The keys #5061 is about. Anything else (parentTenantId, childTenantId) is
 *  structural to its feature and reported as info, not as a leak. */
const LEAK_KEYS = new Set(['tenantId', 'tenant_id']);
const INFO_KEYS = new Set(['parentTenantId', 'childTenantId', 'parent_tenant_id', 'child_tenant_id']);

interface Probe { path: string; route: string; param: string }

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name === 'route.ts') out.push(full);
  }
  return out;
}

function hasGet(file: string): boolean {
  const text = readFileSync(file, 'utf8');
  return /export\s+const\s+GET\b/.test(text) || /export\s*\{[^}]*\bGET\b[^}]*\}/.test(text);
}

/** `/api/tenant/meetings/[id]` -> `/api/tenant/meetings/{id}` */
function toTemplate(file: string): string {
  const dir = file.replace(/^app\/api/, '/api').replace(/\/route\.ts$/, '');
  return dir === '' ? '/api' : dir;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** First `id` in a list response, whichever envelope the route uses. */
function firstId(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  for (const key of ['data', 'rows', 'items', 'results', 'views', 'reports', 'plugins']) {
    const list = payload[key];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (isRecord(item) && typeof item['id'] === 'string' && item['id']) return item['id'];
      }
    } else if (isRecord(list) && typeof list['id'] === 'string' && list['id']) {
      return list['id'];
    }
  }
  return null;
}

interface Finding { path: string; status: number; keyPath: string; key: string; value: string }

/** Deep-walk a parsed response, collecting every occurrence of a target key
 *  with its JSON path, so the report says which collection leaked, not just
 *  that some blob did. */
function findKeys(payload: unknown, keys: Set<string>, prefix = '$', out: Finding[] = [], path = '', status = 0): Finding[] {
  if (Array.isArray(payload)) {
    payload.slice(0, 3).forEach((item, i) => findKeys(item, keys, `${prefix}[${i}]`, out, path, status));
    if (payload.length > 3) findKeys(payload[3], keys, `${prefix}[3+]`, out, path, status);
    return out;
  }
  if (!isRecord(payload)) return out;
  for (const [k, v] of Object.entries(payload)) {
    const here = `${prefix}.${k}`;
    if (keys.has(k)) out.push({ path, status, keyPath: here, key: k, value: JSON.stringify(v)?.slice(0, 60) ?? '' });
    if (isRecord(v) || Array.isArray(v)) findKeys(v, keys, here, out, path, status);
  }
  return out;
}

async function main(): Promise<number> {
  const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 2, ssl: pgSslConfig() });

  // `users` is guarded by tenant_isolation: a bare connection sets no GUCs and
  // reads zero rows. This lookup runs with the super-admin branch ON, and only
  // to learn which account to sign as — every probe afterwards authenticates
  // through the normal session cookie.
  //
  // Preference order: a super-admin whose `lastTenantId` names a workspace
  // (`requireAuth` then answers with that tenant, `isAdmin: true` — the same
  // context an admin browsing the panel gets), then any member. A super-admin
  // session does carry `app.is_super_admin` on the wire, which widens ROW
  // visibility but not the response SHAPE this sweep is asking about; a real
  // member account would answer the same column set.
  const boot = await pool.connect();
  let account: { id: string; email: string } | null = null;
  try {
    await boot.query('BEGIN');
    await boot.query(`SELECT set_config('app.is_super_admin', 'true', true)`);
    const res = await boot.query(
      `SELECT u.id, u.email FROM users u
       WHERE (u.is_super_admin = true AND u.last_tenant_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM tenant_members tm WHERE tm.user_id = u.id)
       ORDER BY (u.is_super_admin AND u.last_tenant_id IS NOT NULL) DESC, u.email
       LIMIT 1`
    );
    await boot.query('COMMIT');
    const row = res.rows[0] as { id: string; email: string } | undefined;
    if (row) account = { id: String(row.id), email: String(row.email) };
  } catch (err) {
    await boot.query('ROLLBACK');
    boot.release();
    await pool.end();
    console.error('[sweep] could not read a tenant admin account:', err instanceof Error ? err.message : err);
    return 2;
  }
  boot.release();
  if (!account) {
    console.error('[sweep] no tenant admin user exists — nothing to sweep as');
    await pool.end();
    return 2;
  }

  const jwtSecret = process.env['JWT_SECRET'];
  if (!jwtSecret) {
    console.error('[sweep] JWT_SECRET is required to mint a session token');
    await pool.end();
    return 2;
  }
  const token = await new SignJWT({ sub: account.id })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('1h')
    .setIssuedAt()
    .sign(new TextEncoder().encode(jwtSecret));
  const tokenHash = createHash('sha256').update(token).digest('hex');

  // sessions_user_own is FOR ALL keyed on app.current_user with no WITH CHECK,
  // so the insert needs the account's own identity.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_user', $1, true)`, [account.id]);
    await client.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 hour')`,
      [account.id, tokenHash]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
    console.error('[sweep] could not mint a session:', err instanceof Error ? err.message : err);
    return 2;
  }
  client.release();
  if (!asJson) console.log(`[sweep] base=${BASE_URL} as tenant user ${account.email} (session minted)`);

  const probes: Probe[] = [];
  for (const file of walk(API_ROOT)) {
    if (!hasGet(file)) continue;
    const template = toTemplate(file);
    if (only && !template.includes(only)) continue;
    const param = /\[([^\]]+)\]/.exec(template)?.[1] ?? '';
    probes.push({ path: template, route: file, param });
  }

  const results: { path: string; status: number; ms: number; idKind: string }[] = [];
  const leaks: Finding[] = [];
  const structural: Finding[] = [];

  const fetchGet = async (path: string): Promise<{ status: number; body: string; ms: number }> => {
    const t0 = Date.now();
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        headers: { cookie: `nucrm_session=${token}` },
        redirect: 'manual',
        // A sweep must never hang on one route: a handler waiting on an
        // external provider (or a pool with no free connection) would stall
        // the whole run, and the report is the point.
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.text();
      return { status: res.status, body, ms: Date.now() - t0 };
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      return { status: timedOut ? 0 : -1, body: timedOut ? 'timeout after 15s' : String(err), ms: Date.now() - t0 };
    }
  };

  const liveIdCache = new Map<string, string | null>();
  const liveId = async (source: string): Promise<string | null> => {
    if (liveIdCache.has(source)) return liveIdCache.get(source) ?? null;
    let id: string | null = null;
    try {
      const p = await fetchGet(source);
      id = p.status === 200 ? firstId(JSON.parse(p.body)) : null;
    } catch { /* unusable source — caller falls back */ }
    liveIdCache.set(source, id);
    return id;
  };

  for (const probe of probes) {
    let path = probe.path;
    let idKind = 'none';
    if (probe.param) {
      const parent = probe.path.replace(new RegExp(`/\\[${probe.param}\\].*$`), '');
      const fromList = await liveId(parent);
      idKind = fromList ? 'list' : 'random';
      path = probe.path.replace(new RegExp(`\\[${probe.param}\\]`), fromList ?? randomUUID());
    }
    const out = await fetchGet(path);
    let parsed: unknown = null;
    try { parsed = JSON.parse(out.body); } catch { /* non-JSON body: nothing to scan */ }
    if (parsed !== null) {
      leaks.push(...findKeys(parsed, LEAK_KEYS, '$', [], path, out.status));
      structural.push(...findKeys(parsed, INFO_KEYS, '$', [], path, out.status));
    }
    results.push({ path, status: out.status, ms: out.ms, idKind });
    if (!asJson) {
      const flag = out.status >= 500 || out.status <= 0 ? 'x' : out.status >= 400 ? '!' : ' ';
      console.log(`${flag} ${String(out.status).padEnd(4)} ${String(out.ms).padStart(5)}ms  id=${idKind.padEnd(6)} ${path}`);
    }
  }

  // Session cleanup in a finally-equivalent: a minted session is a live
  // credential for 1h, and this script must not leave one behind.
  const cleanup = await pool.connect();
  try {
    await cleanup.query('BEGIN');
    await cleanup.query(`SELECT set_config('app.current_user', $1, true)`, [account.id]);
    await cleanup.query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
    await cleanup.query('COMMIT');
  } catch (err) {
    await cleanup.query('ROLLBACK');
    console.error('[sweep] session cleanup FAILED — the minted session is still valid for 1h:',
      err instanceof Error ? err.message : err);
  }
  cleanup.release();
  await pool.end();

  // A timeout or a transport error is as much a failure as a 5xx: both mean
  // the route could not answer a plain authenticated GET.
  const five = results.filter((r) => r.status >= 500 || r.status <= 0);
  if (asJson) {
    console.log(JSON.stringify({ base: BASE_URL, total: results.length, fiveHundred: five, leaks, structural, results }, null, 2));
  } else {
    console.log(`\n[sweep] ${results.length} GET route(s) · ${five.length} 5xx · ${leaks.length} tenantId key occurrence(s) · ${structural.length} structural parent/child key(s)`);
    if (leaks.length > 0) {
      console.log('[sweep] responses carrying an internal tenant identification key:');
      for (const f of leaks) console.log(`      ${f.path} [${f.status}] ${f.keyPath} = ${f.value}`);
    }
    if (structural.length > 0) {
      console.log('[sweep] structural parent/child keys (info — feature shape, not #5061):');
      for (const f of structural) console.log(`      ${f.path} [${f.status}] ${f.keyPath}`);
    }
    if (five.length > 0) {
      console.log('[sweep] 5xx:');
      for (const r of five) console.log(`      ${r.path}`);
    }
  }
  if (five.length > 0) return 1;
  if (failOnLeak && leaks.length > 0) return 1;
  return 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('[sweep] crashed:', err);
  process.exit(2);
});
