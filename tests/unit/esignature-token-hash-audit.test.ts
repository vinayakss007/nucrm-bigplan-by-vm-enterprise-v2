/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * E-signature signer tokens are stored hashed (migration 0168).
 *
 * The per-signer token is the only credential for /api/public/sign/[token]. It
 * used to sit in plaintext in signing_requests.signers[*].token, so a read of the
 * table or a backup let anyone sign as the customer. Now only the SHA-256 hex
 * digest is stored (signers[*].tokenHash, the lib/auth/token-hash.ts convention),
 * the lookup and the 0123 RLS arm compare digests, and the raw token exists only
 * in the emailed link. A resend mints a new token because the old one is gone.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { generateSignerToken, hashSignerToken } from '@/lib/esignature-token';
import { hashTokenCredential } from '@/lib/auth/token-hash';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const UP = 'drizzle/migrations/0168_esignature_signer_token_hash.sql';
const DOWN = 'drizzle/migrations/0168_esignature_signer_token_hash.down.sql';
/** SQL with `--` comments removed, so assertions read only executable text. */
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('signer token hashing helpers', () => {
  it('stores the SHA-256 hex digest, the same function as the other bearer credentials', () => {
    const token = generateSignerToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = hashSignerToken(token);
    expect(digest).toBe(createHash('sha256').update(token).digest('hex'));
    expect(digest).toBe(hashTokenCredential(token));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(generateSignerToken()).not.toBe(token);
  });
});

describe('application code never stores or compares the raw token', () => {
  it('createSigningRequest stores tokenHash and hands the raw token back separately', () => {
    const src = read('lib/esignature.ts');
    expect(src).toContain('tokenHash: hashSignerToken(token)');
    expect(src).not.toMatch(/token:\s*generateSignerToken\(\)/);
    expect(src).toContain('signerTokens');
  });

  it('the public lookup hashes the presented token before SQL and the RLS GUC', () => {
    const src = read('lib/esignature-internal.ts');
    expect(src).toContain('const tokenHash = hashSignerToken(token)');
    expect(src).toContain('setPortalLookupContext({ accessToken: tokenHash }, tx)');
    expect(src).toContain("jsonb_build_object('tokenHash', ${tokenHash}::text)");
    expect(src).not.toMatch(/accessToken:\s*token\b/);
    expect(src).not.toMatch(/s\.token\s*[!=]==/);
  });

  it('the create route mails links from signerTokens; resend rotates the token under a row lock', () => {
    const create = read('app/api/tenant/esignature/route.ts');
    expect(create).toContain('created.signerTokens.map');
    expect(create).not.toMatch(/s\.token as string/);
    const resend = read('app/api/tenant/esignature/[id]/resend/route.ts');
    expect(resend).toContain('generateSignerToken()');
    expect(resend).toContain('tokenHash: hashSignerToken(token)');
    expect(resend).toContain(".for('update'");
    expect(resend).toContain('tx.update(signingRequests)');
    expect(resend).not.toMatch(/s\.token as string/);
  });
});

describe('migration 0168', () => {
  const up = read(UP);
  const down = read(DOWN);

  it('is the next journal entry', () => {
    const journal = JSON.parse(read('drizzle/migrations/meta/_journal.json')) as { entries: { idx: number; tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag === '0168_esignature_signer_token_hash');
    expect(at).toBeGreaterThan(0);
    expect(journal.entries[at]!.idx).toBe(journal.entries[at - 1]!.idx + 1);
  });

  it('backfills tokenHash with the same digest the app computes and drops the plaintext key', () => {
    const sql = code(up);
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    expect(sql).toContain("encode(digest(e.elem ->> 'token', 'sha256'), 'hex')");
    expect(sql).toContain("(e.elem - 'token') || jsonb_build_object(");
    expect(sql).toContain("'tokenHash'");
    // keeps signer order and touches only rows that still hold a plaintext token
    expect(sql).toContain('ORDER BY e.ord');
    expect(sql).toContain("jsonb_path_exists(signers, '$[*].token')");
  });

  it('runs the UPDATE per tenant with app.current_tenant set (RLS-safe under the migrate role)', () => {
    const sql = code(up);
    expect(sql).toMatch(/FOR t IN SELECT id FROM public\.tenants LOOP/);
    expect(sql).toContain("set_config('app.current_tenant', t.id::text, true)");
    expect(sql).toContain('WHERE tenant_id = t.id');
  });

  it('re-points the credential arm at tokenHash, still SELECT-only and fail-closed', () => {
    const sql = code(up);
    expect(sql).toContain('DROP POLICY IF EXISTS "signing_requests_signer_credential_lookup"');
    expect(sql).toContain('CREATE POLICY "signing_requests_signer_credential_lookup" ON "signing_requests"');
    expect(sql).toMatch(/FOR SELECT/);
    expect(sql).toContain("jsonb_build_object('tokenHash', current_setting('app.portal_lookup_token', true))");
    expect(sql).toContain("coalesce(NULLIF(current_setting('app.portal_lookup_token', true), ''), '') <> ''");
    expect(sql).not.toMatch(/jsonb_build_object\('token',/);
  });

  it('down restores the 0123 arm and does not touch data', () => {
    const sql = code(down);
    expect(sql).toContain("jsonb_build_object('token', current_setting('app.portal_lookup_token', true))");
    expect(sql).not.toMatch(/UPDATE\s/i);
  });
});
