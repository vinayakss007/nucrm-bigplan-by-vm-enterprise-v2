/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #3: a signer's token is the only credential for POST /api/public/sign/[token].
 * GET /api/tenant/esignature returned whole rows to anyone with `contracts.view`
 * (default viewer and sales_rep), so they could sign as the customer. The create
 * response also carried the links. Now no workspace response carries a token or a
 * link; the sender (or an admin) can have the link re-mailed to the signer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { DEFAULT_ROLE_PERMISSIONS } from '@/lib/permissions/definitions';

const TOKEN_A = 'tokAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TOKEN_B = 'tokBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
// 0168: rows store only the SHA-256 digest of each signer token.
const HASH_A = createHash('sha256').update(TOKEN_A).digest('hex');
const HASH_B = createHash('sha256').update(TOKEN_B).digest('hex');
const REQ_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = 'd0c00000-0000-4000-8000-000000000123';

const h = vi.hoisted(() => ({
  ctx: {
    userId: 'u-sender', tenantId: 't1', roleSlug: 'viewer', permissions: {} as Record<string, boolean>,
    isAdmin: false, isSuperAdmin: false,
  },
  listRows: [] as Array<Record<string, unknown>>,
  resendRow: null as Record<string, unknown> | null,
  emailSignerLinks: vi.fn(async (_t: string, _d: string, links: Array<{ email: string; url: string }>) => links.map((l) => l.email)),
  created: null as Record<string, unknown> | null,
  resendUpdates: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/modules/gate', () => ({ requireModule: vi.fn(async () => null) }));
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return {
    requireAuth: vi.fn(async () => h.ctx),
    requirePerm: (ctx: typeof h.ctx, perm: string) =>
      ctx.isAdmin || ctx.isSuperAdmin || ctx.permissions['all'] === true || ctx.permissions[perm] === true
        ? null
        : NextResponse.json({ error: `Permission denied: ${perm} required` }, { status: 403 }),
  };
});
vi.mock('@/drizzle/db', () => {
  const chain: Record<string, unknown> = {};
  for (const k of ['from', 'where', 'orderBy', 'limit']) chain[k] = () => chain;
  chain['offset'] = () => Promise.resolve(h.listRows);
  return { db: { select: () => chain } };
});
vi.mock('@/lib/db/rls', () => ({
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => {
    const chain: Record<string, unknown> = {};
    for (const k of ['from', 'innerJoin', 'where', 'limit']) chain[k] = () => chain;
    chain['for'] = () => Promise.resolve(h.resendRow ? [h.resendRow] : []);
    const update = () => ({
      set: (values: Record<string, unknown>) => {
        h.resendUpdates.push(values);
        return { where: () => Promise.resolve(undefined) };
      },
    });
    return fn({ select: () => chain, update });
  },
}));
vi.mock('@/lib/esignature', () => ({
  createSigningRequest: vi.fn(async (input: { signers: Array<{ name: string; email: string }>; metadata: Record<string, unknown> }) => {
    h.created = {
      id: REQ_ID, tenantId: 't1', documentId: DOC_ID, provider: 'internal', status: 'sent', externalId: 'internal-x',
      signers: input.signers.map((s, i) => ({ ...s, tokenHash: i === 0 ? HASH_A : HASH_B, signedAt: null, declinedAt: null })),
      metadata: input.metadata,
      signerTokens: input.signers.map((s, i) => ({ email: s.email, name: s.name, token: i === 0 ? TOKEN_A : TOKEN_B })),
    };
    return h.created;
  }),
}));
vi.mock('@/lib/esignature-invite-email', () => ({ emailSignerLinks: h.emailSignerLinks }));

import { GET, POST } from '@/app/api/tenant/esignature/route';
import { POST as RESEND } from '@/app/api/tenant/esignature/[id]/resend/route';
import { redactSigners, canResendSigning } from '@/lib/esignature-redact';

function row(over: Record<string, unknown> = {}) {
  return {
    id: REQ_ID, tenantId: 't1', documentId: DOC_ID, provider: 'internal', status: 'sent', externalId: 'internal-x',
    signers: [
      { name: 'Cust', email: 'cust@acme.example', tokenHash: HASH_A, signedAt: null, declinedAt: null },
      { name: 'Done', email: 'done@acme.example', tokenHash: HASH_B, signedAt: '2027-01-01T00:00:00.000Z', declinedAt: null },
    ],
    metadata: { sent_by: 'u-sender' },
    createdAt: new Date('2027-01-01'),
    documentDeletedAt: null,
    ...over,
  };
}

const req = (method: string, path: string, body?: unknown) =>
  new NextRequest(new URL(`http://localhost${path}`), {
    method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const resend = (body: unknown = {}) => RESEND(req('POST', `/api/tenant/esignature/${REQ_ID}/resend`, body), { params: Promise.resolve({ id: REQ_ID }) });

function as(role: 'viewer' | 'sales_rep' | 'manager', userId = 'u-other') {
  Object.assign(h.ctx, { roleSlug: role, userId, isAdmin: false, permissions: { ...DEFAULT_ROLE_PERMISSIONS[role] } });
}

beforeEach(() => {
  h.listRows = [row()];
  h.resendRow = row();
  h.emailSignerLinks.mockClear();
  h.resendUpdates = [];
  as('viewer');
});

describe('GET /api/tenant/esignature never returns signer tokens', () => {
  for (const role of ['viewer', 'sales_rep'] as const) {
    it(`as ${role}: no token anywhere, status per signer, no resend`, async () => {
      as(role);
      const res = await GET(req('GET', '/api/tenant/esignature'));
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(TOKEN_A);
      expect(text).not.toContain(TOKEN_B);
      expect(text).not.toContain(HASH_A);
      expect(text).not.toMatch(/"token"/);
      expect(text).not.toMatch(/"tokenHash"/);
      expect(text).not.toContain('/p/sign/');
      const body = JSON.parse(text);
      expect(body.data[0].signers.map((s: { status: string }) => s.status)).toEqual(['pending', 'signed']);
      expect(body.data[0].canResend).toBe(false);
    });
  }

  it('offers resend to the sender and to an admin only', async () => {
    as('manager', 'u-sender');
    h.ctx.permissions['contracts.sign'] = true;
    expect((await (await GET(req('GET', '/api/tenant/esignature'))).json()).data[0].canResend).toBe(true);
    h.ctx.userId = 'u-other';
    expect((await (await GET(req('GET', '/api/tenant/esignature'))).json()).data[0].canResend).toBe(false);
    h.ctx.isAdmin = true;
    expect((await (await GET(req('GET', '/api/tenant/esignature'))).json()).data[0].canResend).toBe(true);
  });
});

describe('POST /api/tenant/esignature mails the links and returns none', () => {
  it('emails each signer their link; the response has no token or link', async () => {
    Object.assign(h.ctx, { userId: 'u-sender', isAdmin: false, permissions: { 'contracts.sign': true } });
    h.emailSignerLinks.mockImplementationOnce(async () => ['a@acme.example']);
    const res = await POST(req('POST', '/api/tenant/esignature', {
      documentId: DOC_ID, provider: 'internal',
      signers: [{ name: 'A', email: 'a@acme.example' }, { name: 'B', email: 'b@acme.example' }],
      metadata: { sent_by: 'u-spoofed', note: 'x' },
    }));
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(TOKEN_A);
    expect(text).not.toContain(TOKEN_B);
    expect(text).not.toContain('/p/sign/');
    expect(text).not.toContain('signerLinks');
    expect(text).not.toContain('signerTokens');
    expect(text).not.toContain(HASH_A);
    const body = JSON.parse(text);
    expect(body.notEmailed).toEqual(['b@acme.example']);
    expect(body.data.canResend).toBe(true);
    // The server, not the client, records the sender.
    expect((h.created!.metadata as Record<string, unknown>)['sent_by']).toBe('u-sender');
    const links = h.emailSignerLinks.mock.calls[0]![2];
    expect(links.map((l) => l.url.endsWith(`/p/sign/${TOKEN_A}`) || l.url.endsWith(`/p/sign/${TOKEN_B}`))).toEqual([true, true]);
  });
});

describe('POST /api/tenant/esignature/[id]/resend', () => {
  it('refuses viewer and sales_rep (no contracts.sign)', async () => {
    for (const role of ['viewer', 'sales_rep'] as const) {
      as(role, 'u-sender');
      expect((await resend()).status).toBe(403);
    }
    expect(h.emailSignerLinks).not.toHaveBeenCalled();
  });

  it('refuses a contracts.sign user who did not send the request', async () => {
    Object.assign(h.ctx, { userId: 'u-other', permissions: { 'contracts.sign': true } });
    expect((await resend()).status).toBe(403);
    expect(h.emailSignerLinks).not.toHaveBeenCalled();
  });

  it('lets the sender re-mail pending signers only, and returns no link', async () => {
    Object.assign(h.ctx, { userId: 'u-sender', permissions: { 'contracts.sign': true } });
    const res = await resend();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(TOKEN_A);
    expect(text).not.toContain('/p/sign/');
    expect(JSON.parse(text).data).toEqual({ emailed: ['cust@acme.example'], notEmailed: [] });
    const links = h.emailSignerLinks.mock.calls[0]![2];
    expect(links).toHaveLength(1);
    // 0168: the old raw token is not stored, so a resend mints a new one, stores
    // its digest in place of the old, and mails the new link.
    const newToken = links[0]!.url.split('/p/sign/')[1]!;
    expect(newToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken).not.toBe(TOKEN_A);
    expect(h.resendUpdates).toHaveLength(1);
    const stored = h.resendUpdates[0]!['signers'] as Array<Record<string, unknown>>;
    expect(stored[0]!['tokenHash']).toBe(createHash('sha256').update(newToken).digest('hex'));
    expect(stored[0]).not.toHaveProperty('token');
    // the answered signer keeps their digest untouched
    expect(stored[1]!['tokenHash']).toBe(HASH_B);
  });

  it('lets an admin resend a request without a recorded sender', async () => {
    h.resendRow = row({ metadata: {} });
    Object.assign(h.ctx, { userId: 'u-admin', isAdmin: true, permissions: {} });
    expect((await resend({ email: 'CUST@acme.example' })).status).toBe(200);
  });

  it('409s for a finished request, an answered signer, or an external provider', async () => {
    Object.assign(h.ctx, { userId: 'u-sender', isAdmin: true });
    h.resendRow = row({ status: 'signed' });
    expect((await resend()).status).toBe(409);
    h.resendRow = row();
    expect((await resend({ email: 'done@acme.example' })).status).toBe(409);
    h.resendRow = row({ provider: 'docusign' });
    expect((await resend()).status).toBe(409);
    h.resendRow = row({ documentDeletedAt: new Date() });
    expect((await resend()).status).toBe(409);
    expect(h.emailSignerLinks).not.toHaveBeenCalled();
    expect(h.resendUpdates).toHaveLength(0);
  });

  it('404s for a request outside the workspace', async () => {
    Object.assign(h.ctx, { isAdmin: true });
    h.resendRow = null;
    expect((await resend()).status).toBe(404);
  });
});

describe('redaction helpers', () => {
  it('keeps only the public signer fields', () => {
    const out = redactSigners([{ name: 'A', email: 'a@x', order: 1, role: 'cfo', token: 't', tokenHash: 'h', extra: 1, declinedAt: '2027-01-01' }]);
    expect(out).toEqual([{ name: 'A', email: 'a@x', order: 1, role: 'cfo', status: 'declined', signedAt: null, declinedAt: '2027-01-01' }]);
    expect(redactSigners(null)).toEqual([]);
  });

  it('never allows resend on a non-internal or finished request', () => {
    const admin = { userId: 'u', isAdmin: true };
    expect(canResendSigning(admin, { provider: 'hellosign', status: 'sent' })).toBe(false);
    expect(canResendSigning(admin, { provider: 'internal', status: 'expired' })).toBe(false);
    expect(canResendSigning(admin, { provider: 'internal', status: 'viewed' })).toBe(true);
  });

  it('the e-signature page has no copy-link control and never renders a signing URL', () => {
    const src = readFileSync(join(process.cwd(), 'app/tenant/esignature/page.tsx'), 'utf8');
    expect(src).not.toMatch(/clipboard/);
    expect(src).not.toMatch(/signerLinks/);
    expect(src).toMatch(/\/resend`/);
  });
});
