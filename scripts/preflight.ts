#!/usr/bin/env npx tsx
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Startup preflight — fail fast so the app never boots half-broken.
 *
 * "When started, everything works" means the process either comes up fully
 * functional or refuses to start with a clear, actionable reason. This script
 * validates every critical startup dependency BEFORE `next start`:
 *
 *   1. Required env vars are present.
 *   2. Secrets are real (not the .env.example placeholders, not too short).
 *   3. The database is reachable (SELECT 1).
 *   4. Migrations have been applied (drizzle ledger is non-empty).
 *   5. TLS is enforced for the DB connection in production.
 *   6. Redis is reachable when REDIS_URL is configured.
 *   7. Email is configured (Resend or SMTP).
 *   8. Off-site backup storage is configured (so backups survive host loss).
 *   9. Row-Level Security is actually ENFORCED against the connecting role
 *      (#C1) — not merely present. A DB where the app connects as the table
 *      owner without FORCE ROW LEVEL SECURITY has policies that are inert, so
 *      tenant isolation silently degrades to app-level filtering only. In
 *      production this is a hard failure.
 *     9b. FORCE ROW LEVEL SECURITY holds over EVERY table in `public`, not only the
 *      uuid-`tenant_id` ones (#3302). The two screens above select tables by that
 *      column, so a table without one can be enabled, un-FORCED and entirely absent
 *      from the reported score — which is how `ai_providers` stayed hidden.
 *
 * Severity model:
 *   - FAIL  → hard blocker. Process exits non-zero; do not start the app.
 *   - WARN  → degraded but serviceable in the current NODE_ENV. In production
 *             some warnings are promoted to failures (email, backup storage).
 *
 * Usage:
 *   npx tsx scripts/preflight.ts          # respects NODE_ENV
 *   npm run preflight
 *   STRICT=true npm run preflight         # treat all warnings as failures
 *
 * Exit codes: 0 = ok (warnings allowed), 1 = one or more hard failures.
 */

import { Pool } from 'pg';

import {
  FULL_FORCE_RLS_CENSUS_SQL,
  evaluateForceRlsCensus,
  formatForceRlsCensus,
} from '../lib/db/least-privilege';

const IS_PROD = process.env.NODE_ENV === 'production';
const STRICT = process.env.STRICT === 'true';

type Level = 'ok' | 'warn' | 'fail';
interface Result {
  name: string;
  level: Level;
  detail: string;
}

const results: Result[] = [];
const ok = (name: string, detail = '') => results.push({ name, level: 'ok', detail });
const warn = (name: string, detail: string) => results.push({ name, level: 'warn', detail });
const fail = (name: string, detail: string) => results.push({ name, level: 'fail', detail });

/**
 * Record a check that is a hard failure in production but only a warning
 * elsewhere (e.g. email, off-site backups — needed for a real deploy, not for
 * local dev).
 */
const prodFail = (name: string, detail: string) =>
  IS_PROD ? fail(name, detail) : warn(name, detail);

// ── Known placeholder values from .env.example that must never ship ──────────
const PLACEHOLDER_SECRETS = new Set([
  '',
  're_xxxxxx',
  'your-access-key',
  'your-secret-key',
  'generate-a-random-password-here',
  'sk_test_xxxxxx',
  'whsec_xxxxxx',
]);

function isPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const v = value.trim();
  if (PLACEHOLDER_SECRETS.has(v)) return true;
  return /^(changeme|placeholder|example|test|dev|todo|xxx+)$/i.test(v);
}

// ── 1 + 2. Required env vars + secret strength ───────────────────────────────
function checkEnv(): void {
  const required = ['DATABASE_URL', 'JWT_SECRET', 'SESSION_SECRET', 'NEXT_PUBLIC_APP_URL', 'CRON_SECRET'];
  for (const key of required) {
    const val = process.env[key];
    if (!val || val.trim() === '') {
      fail(`env:${key}`, 'required but not set');
    } else {
      ok(`env:${key}`);
    }
  }

  // Secret strength: reject placeholders and too-short values for the crypto secrets.
  const secrets = ['JWT_SECRET', 'SESSION_SECRET', 'CRON_SECRET'];
  for (const key of secrets) {
    const val = process.env[key];
    if (!val) continue; // already reported by the required check
    if (isPlaceholder(val)) {
      fail(`secret:${key}`, 'is a placeholder/weak value — generate a real secret');
    } else if (val.length < 16) {
      const detail = `only ${val.length} chars — use >= 32 (openssl rand -base64 48)`;
      IS_PROD ? fail(`secret:${key}`, detail) : warn(`secret:${key}`, detail);
    } else {
      ok(`secret:${key}`);
    }
  }
}

// ── 3 + 4 + 5. Database reachable, migrated, TLS-enforced ────────────────────
async function checkDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) return; // reported by checkEnv

  // 5. TLS enforcement in production.
  const sslmode = url.match(/[?&]sslmode=([^&#]+)/i)?.[1]?.toLowerCase();
  if (sslmode === 'disable') {
    if (IS_PROD) {
      fail('db:tls', 'sslmode=disable in production exposes credentials + PII (SOC2/GDPR blocker)');
    } else {
      warn('db:tls', 'sslmode=disable — acceptable for local/dev only, never production');
    }
  } else if (sslmode) {
    // #1971: node-postgres v8 aliases prefer/require/verify-ca to verify-full
    // and lets the URL param override the explicit ssl object built by
    // pgSslConfig() — so any sslmode= in DATABASE_URL fights the documented
    // DATABASE_SSL / DATABASE_SSL_REJECT_UNAUTHORIZED knobs.
    warn(
      'db:tls',
      `sslmode=${sslmode} in DATABASE_URL overrides the shared TLS policy (pg v8 treats it as verify-full; DATABASE_SSL knobs silently do nothing). Drop the param and use DATABASE_SSL / DATABASE_SSL_REJECT_UNAUTHORIZED.`
    );
  } else {
    ok('db:tls');
  }

  // Use the app's shared SSL policy so this matches every runtime pool.
  let ssl: false | { rejectUnauthorized: boolean } = false;
  try {
    const mod = await import('../lib/db/ssl-config');
    ssl = mod.pgSslConfig();
  } catch {
    // Fall back to no ssl override if the helper can't be loaded.
  }

  const pool = new Pool({ connectionString: url, max: 1, ssl, connectionTimeoutMillis: 8000 });
  try {
    // 3. Reachable?
    await pool.query('SELECT 1');
    ok('db:reachable');

    // 4. Migrated? drizzle.__drizzle_migrations is the ledger migrate() consults.
    const ledger = await pool.query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations'
       ) AS present`
    );
    if (!ledger.rows[0]?.present) {
      // No ledger at all — schema was never migrated (or built via db:push).
      fail('db:migrations', 'drizzle migration ledger absent — run `npm run db:migrate`');
    } else {
      const count = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM "drizzle"."__drizzle_migrations"`
      );
      const n = parseInt(count.rows[0]?.n ?? '0', 10);
      if (n === 0) {
        fail('db:migrations', 'migration ledger is empty — run `npm run db:migrate`');
      } else {
        ok('db:migrations', `${n} migration(s) applied`);
      }
    }
  } catch (err) {
    fail('db:reachable', `cannot connect: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await pool.end().catch(() => {});
  }
}

// ── 6. Redis reachable (only when configured) ────────────────────────────────
async function checkRedis(): Promise<void> {
  const url = process.env.REDIS_URL;
  if (!url) {
    warn('redis', 'REDIS_URL not set — rate limiting/cron dedup fall back to in-memory (single-instance only)');
    return;
  }
  try {
    const IORedis = (await import('ioredis')).default;
    const client = new IORedis(url, {
      lazyConnect: true,
      connectTimeout: 5000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    try {
      await client.connect();
      const pong = await client.ping();
      if (pong === 'PONG') ok('redis'); else warn('redis', `unexpected ping reply: ${pong}`);
    } finally {
      client.disconnect();
    }
  } catch (err) {
    prodFail('redis', `REDIS_URL set but unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── 7. Email configured ──────────────────────────────────────────────────────
function checkEmail(): void {
  const resend = process.env.RESEND_API_KEY;
  const smtpHost = process.env.SMTP_HOST;
  const resendOk = !!resend && !isPlaceholder(resend);
  const smtpOk = !!smtpHost && smtpHost.trim() !== '';

  if (resendOk || smtpOk) {
    ok('email', resendOk ? 'Resend' : 'SMTP');
  } else {
    prodFail('email', 'no RESEND_API_KEY or SMTP_HOST — password resets/invites/notifications will not send');
  }

  // A transport that "works" is not mail that arrives. These three fail silently: the app logs a successful
  // send and nobody ever receives it (seen on the production VM, 2026-12-29).
  if (!resendOk && smtpOk && isLoopbackHost(smtpHost!)) {
    prodFail('email:delivery', `SMTP_HOST=${smtpHost} is a local mail sink (e.g. Mailpit) — mail is captured, never delivered`);
  }
  const from = (process.env.SMTP_FROM_EMAIL || '').trim(); // the sender lib/email/service.ts actually uses
  const fromDomain = from.includes('@') ? from.split('@').pop()!.replace(/>$/, '').toLowerCase() : '';
  if (!from) {
    prodFail('email:from', 'SMTP_FROM_EMAIL is not set — the sender falls back to a domain you do not own');
  } else if (PLACEHOLDER_DOMAINS.has(fromDomain) || fromDomain.endsWith('.local') || fromDomain === 'localhost') {
    prodFail('email:from', `sender ${from} uses a placeholder domain — real mail servers reject or spam it (no SPF/DKIM possible)`);
  } else {
    ok('email:from', from);
  }
  checkPublicUrl('APP_URL');
  checkPublicUrl('NEXT_PUBLIC_APP_URL');
}

const PLACEHOLDER_DOMAINS = new Set(['yourdomain.com', 'example.com', 'example.org', 'example.net', 'domain.com', 'test.com']);

function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '::1' || h.startsWith('127.');
}

/** Links in every email are built from these: a localhost or plain-HTTP base sends recipients nowhere (or to http). */
function checkPublicUrl(key: string): void {
  const raw = process.env[key];
  if (!raw) return;
  let url: URL;
  try { url = new URL(raw); } catch { prodFail(`url:${key}`, `${raw} is not a valid URL`); return; }
  if (isLoopbackHost(url.hostname)) {
    prodFail(`url:${key}`, `${raw} points at this machine — links in emails and redirects will not work for anyone else`);
  } else if (url.protocol !== 'https:') {
    prodFail(`url:${key}`, `${raw} is plain HTTP — session cookies and email links need HTTPS on a real domain`);
  } else {
    ok(`url:${key}`, url.origin);
  }
}

// ── 8. Off-site backup storage ────────────────────────────────────────────────
async function checkBackupStorage(): Promise<void> {
  try {
    const { getS3Config } = await import('../lib/storage/s3-config');
    const cfg = getS3Config();
    const bucket = cfg.backupBucket || (cfg as { bucket?: string }).bucket;
    if (cfg.configured && bucket) {
      ok('backup:storage', `off-site bucket "${bucket}"`);
    } else {
      prodFail(
        'backup:storage',
        'S3/R2 not fully configured — backups stay on the host and do NOT survive host loss'
      );
    }
  } catch (err) {
    prodFail('backup:storage', `could not resolve S3 config: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── 9. RLS actually enforced against the connecting role (#C1) ───────────────
// Isolation has two halves and BOTH must hold: (a) tenant-scoped tables have
// RLS + a policy, and (b) the role we connect as is SUBJECT to those policies.
// A table's owner is EXEMPT from its own RLS unless the table is FORCE ROW
// LEVEL SECURITY, and a BYPASSRLS/superuser role is always exempt. Checking
// only (a) is how a DB ends up with 160+ policies and zero enforcement.
async function checkRlsEnforced(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) return; // reported by checkEnv

  let ssl: false | { rejectUnauthorized: boolean } = false;
  try {
    const mod = await import('../lib/db/ssl-config');
    ssl = mod.pgSslConfig();
  } catch { /* fall back to no ssl override */ }

  const pool = new Pool({ connectionString: url, max: 1, ssl, connectionTimeoutMillis: 8000 });
  try {
    const who = await pool.query<{ current_role: string; is_superuser: boolean; bypass_rls: boolean }>(
      `SELECT current_user AS current_role, rolsuper AS is_superuser, rolbypassrls AS bypass_rls
         FROM pg_roles WHERE rolname = current_user`
    );
    const role = who.rows[0];
    if (!role) { prodFail('db:rls', 'could not determine connecting role'); return; }

    // Per-table state for uuid tenant-scoped tables.
    const { rows } = await pool.query<{
      table_name: string; rls_enabled: boolean; rls_forced: boolean; is_owner: boolean; has_policy: boolean;
    }>(`
      SELECT c.relname                       AS table_name,
             c.relrowsecurity                AS rls_enabled,
             c.relforcerowsecurity           AS rls_forced,
             (c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)) AS is_owner,
             (p.polname IS NOT NULL)         AS has_policy
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attisdropped = false
        JOIN pg_type t ON t.oid = a.atttypid AND t.typname = 'uuid'
        LEFT JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'tenant_isolation'
       WHERE n.nspname = 'public' AND c.relkind = 'r'`);

    if (rows.length === 0) { prodFail('db:rls', 'no uuid tenant-scoped tables found — cannot verify isolation'); return; }

    const roleExempt = role.is_superuser || role.bypass_rls;
    const noRls = rows.filter((r) => !r.rls_enabled).map((r) => r.table_name);
    const noPolicy = rows.filter((r) => !r.has_policy).map((r) => r.table_name);
    // A table is NOT enforced against us when we own it and it is not FORCE'd.
    const ownerInert = rows.filter((r) => r.is_owner && !r.rls_forced).map((r) => r.table_name);

    if (roleExempt) {
      prodFail('db:rls', `connecting role "${role.current_role}" is ${role.is_superuser ? 'a superuser' : 'BYPASSRLS'} — RLS is NOT enforced against it. Connect as a non-owner, non-BYPASSRLS role (e.g. nucrm_app).`);
    } else if (ownerInert.length) {
      prodFail('db:rls', `RLS is INERT on ${ownerInert.length} table(s): "${role.current_role}" owns them and they are not FORCE ROW LEVEL SECURITY (e.g. ${ownerInert.slice(0, 3).join(', ')}). Apply migration 0068 (FORCE RLS) or connect as a non-owner role.`);
    } else if (noRls.length || noPolicy.length) {
      prodFail('db:rls', `${noRls.length} table(s) without RLS, ${noPolicy.length} without a tenant_isolation policy (e.g. ${[...noRls, ...noPolicy].slice(0, 3).join(', ')}).`);
    } else {
      ok('db:rls', `enforced for role "${role.current_role}" across ${rows.length} table(s)`);
    }

    // #3302 — the check above is scoped by `JOIN pg_attribute … attname =
    // 'tenant_id'`, so its denominator excludes every table without a uuid tenant
    // column, and `ai_providers` (RLS enabled, no FORCE, two policies, no tenant_id)
    // sat outside it while this step printed a pass for the whole schema. The census
    // has no column criterion, so a table cannot fall between its rows and the report.
    // It is its own check name rather than another branch of `db:rls`: an operator
    // reading `role … enforced across 194 table(s)` must not be able to mistake that
    // for "all 226".
    const censusRows = await pool.query<{
      table_name: string; rls_enabled: boolean; rls_forced: boolean; is_owner: boolean; has_policy: boolean;
    }>(FULL_FORCE_RLS_CENSUS_SQL);
    const census = evaluateForceRlsCensus(censusRows.rows);
    if (census.ok) {
      ok('db:force-rls', formatForceRlsCensus(census));
    } else {
      prodFail('db:force-rls', `${formatForceRlsCensus(census)} — FORCE is what makes a table's policies bind its owner, and 0068's loop cannot cover a table enabled after it ran. Add ALTER TABLE … FORCE ROW LEVEL SECURITY in a new migration (see 0141).`);
    }
  } catch (err) {
    prodFail('db:rls', `could not verify RLS enforcement: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function main(): Promise<void> {
  console.log(`\nNuCRM preflight  (NODE_ENV=${process.env.NODE_ENV ?? 'undefined'}${STRICT ? ', STRICT' : ''})`);
  console.log('='.repeat(52));

  checkEnv();
  await checkDatabase();
  await checkRlsEnforced();
  await checkRedis();
  checkEmail();
  await checkBackupStorage();

  const icon: Record<Level, string> = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL' };
  for (const r of results) {
    console.log(`  [${icon[r.level]}] ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  }

  const failures = results.filter((r) => r.level === 'fail');
  const warnings = results.filter((r) => r.level === 'warn');

  // In STRICT mode, warnings are promoted to hard failures.
  const hardFailCount = failures.length + (STRICT ? warnings.length : 0);

  console.log('');
  console.log(
    `Summary: ${results.filter((r) => r.level === 'ok').length} ok, ` +
    `${warnings.length} warn, ${failures.length} fail`
  );

  if (hardFailCount > 0) {
    console.error(`\nPREFLIGHT FAILED — refusing to start (${hardFailCount} blocker(s)). Fix the above and retry.\n`);
    process.exit(1);
  }
  console.log('\nPREFLIGHT PASSED — safe to start.\n');
}

main().catch((err) => {
  console.error('\npreflight crashed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
