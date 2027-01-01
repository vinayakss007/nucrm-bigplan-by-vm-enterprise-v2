/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #12: anonymous POST /api/public/tickets answered 404 "No account found
 * with this email" or 201, and filed the ticket under the real contact. Anyone
 * with a workspace id could list its customers and file tickets in their name.
 *
 * Now the anonymous path never reads `contacts`: it files the ticket unverified
 * with no contact, mails a confirmation link, and answers the same 202 for every
 * address. Confirming the link attaches the ticket to the contact.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const TENANT = '11111111-1111-4111-8111-111111111111';
const TICKET = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  identity: null as null | { tenantId: string; email: string },
  tenantRow: { name: 'Acme Support' } as { name: string } | null,
  contactReads: 0,
  inserted: [] as Array<Record<string, unknown>>,
  ticketRow: null as null | { id: string; metadata: Record<string, unknown> },
  contactRow: null as null | { id: string; companyId: string | null },
  updates: [] as Array<Record<string, unknown>>,
  updateReturns: 1,
  emails: [] as Array<{ to: string; token: string; subject: string; workspace: string }>,
  rateCalls: [] as Array<{ action?: string; scopeKey?: string }>,
  csrfDenied: false,
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (_r: unknown, o: { action?: string; scopeKey?: string }) => { h.rateCalls.push(o); return null; }),
}));
vi.mock('@/lib/portal-auth', () => ({
  resolvePortalIdentity: async () => h.identity,
  resolvePortalContact: async () => null,
}));
vi.mock('@/lib/auth/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return { requireCsrf: () => (h.csrfDenied ? NextResponse.json({ error: 'CSRF' }, { status: 403 }) : null) };
});
vi.mock('@/lib/public-ticket-confirmation-email', () => ({
  sendTicketConfirmationEmail: vi.fn(async (o: { to: string; token: string; subject: string; workspace: string }) => { h.emails.push(o); }),
}));
vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: 'none',
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => {
    const selectChain = (rows: () => unknown[]) => {
      const c: Record<string, unknown> = {};
      c['from'] = (table: { [k: symbol]: unknown }) => {
        const name = (table as unknown as Record<symbol, string>)[Symbol.for('drizzle:Name')];
        if (name === 'contacts') h.contactReads += 1;
        c['__rows'] = name === 'contacts' ? () => (h.contactRow ? [h.contactRow] : []) : rows;
        return c;
      };
      c['where'] = () => c;
      c['limit'] = async () => (c['__rows'] as () => unknown[])();
      return c;
    };
    return fn({
      query: {
        tenants: { findFirst: async () => h.tenantRow },
        contacts: { findFirst: async () => { h.contactReads += 1; return null; } },
      },
      select: () => selectChain(() => (h.ticketRow ? [h.ticketRow] : [])),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          h.inserted.push(v);
          return { returning: async () => [{ id: TICKET }] };
        },
      }),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: () => ({ returning: async () => { h.updates.push(v); return Array.from({ length: h.updateReturns }, () => ({ id: TICKET })); } }),
        }),
      }),
    });
  },
}));

import { POST } from '@/app/api/public/tickets/route';
import { POST as CONFIRM } from '@/app/api/public/tickets/confirm/route';
import {
  PUBLIC_SUBMISSION_KEY, buildConfirmToken, newSubmission, parseConfirmToken, secretMatches, unverifiedPriority,
} from '@/lib/public-ticket-confirmation';

const post = (body: Record<string, unknown>) => new NextRequest(new URL('http://localhost/api/public/tickets'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const confirm = (token: string) => CONFIRM(new NextRequest(new URL('http://localhost/api/public/tickets/confirm'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
}));

beforeEach(() => {
  Object.assign(h, {
    identity: null, tenantRow: { name: 'Acme Support' }, contactReads: 0, inserted: [], ticketRow: null,
    contactRow: null, updates: [], updateReturns: 1, emails: [], rateCalls: [], csrfDenied: false,
  });
});

describe('anonymous POST /api/public/tickets', () => {
  it('answers a customer and a stranger identically, and never reads contacts', async () => {
    const a = await POST(post({ email: 'customer@acme.example', subject: 'help', tenant_id: TENANT }));
    const b = await POST(post({ email: 'nobody@else.example', subject: 'help', tenant_id: TENANT }));
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(await a.text()).toBe(await b.text());
    expect(h.contactReads).toBe(0);
  });

  it('files the ticket with no contact, unverified, at most medium priority', async () => {
    await POST(post({ email: 'Customer@Acme.example', subject: 'help', priority: 'urgent', tenant_id: TENANT }));
    expect(h.inserted).toHaveLength(1);
    const row = h.inserted[0]!;
    expect(row['contactId']).toBeNull();
    expect(row['tenantId']).toBe(TENANT);
    expect(row['priority']).toBe('medium');
    const meta = (row['metadata'] as Record<string, Record<string, unknown>>)[PUBLIC_SUBMISSION_KEY]!;
    expect(meta).toMatchObject({ email: 'customer@acme.example', verified: false, requested_priority: 'urgent' });
    expect(typeof meta['token_hash']).toBe('string');
  });

  it('mails the confirmation link to the address and keeps the secret out of the response and the row', async () => {
    const res = await POST(post({ email: 'customer@acme.example', subject: 'help', tenant_id: TENANT }));
    expect(h.emails).toHaveLength(1);
    const mail = h.emails[0]!;
    expect(mail.to).toBe('customer@acme.example');
    expect(mail.workspace).toBe('Acme Support');
    const parsed = parseConfirmToken(mail.token)!;
    expect(parsed).toMatchObject({ tenantId: TENANT, ticketId: TICKET });
    expect(await res.text()).not.toContain(parsed.secret);
    expect(JSON.stringify(h.inserted[0])).not.toContain(parsed.secret);
  });

  it('rate-limits per IP, per workspace and per address', async () => {
    await POST(post({ email: 'X@acme.example', subject: 'help', tenant_id: TENANT }));
    expect(h.rateCalls.map((c) => c.action)).toEqual([
      'public-tickets-create', 'public-tickets-create-workspace', 'public-tickets-create-address',
    ]);
    expect(h.rateCalls[1]!.scopeKey).toBe(TENANT);
    expect(h.rateCalls[2]!.scopeKey).toBe(`${TENANT}:x@acme.example`);
  });

  it('files and mails nothing for an unknown workspace, with the same answer', async () => {
    const known = await (await POST(post({ email: 'a@acme.example', subject: 'help', tenant_id: TENANT }))).text();
    h.inserted = []; h.emails = []; h.tenantRow = null;
    const res = await POST(post({ email: 'a@acme.example', subject: 'help', tenant_id: TENANT }));
    expect(res.status).toBe(202);
    expect(await res.text()).toBe(known);
    expect(h.inserted).toHaveLength(0);
    expect(h.emails).toHaveLength(0);
  });

  it('still files a signed-in customer\'s ticket through their identity', async () => {
    h.identity = { tenantId: TENANT, email: 'customer@acme.example' };
    const res = await POST(post({ email: 'ignored@x.example', subject: 'help', tenant_id: TENANT }));
    // The mock has no contact for the identity, which is the deleted-contact 404.
    expect(res.status).toBe(404);
    expect(h.contactReads).toBe(1);
    expect(h.emails).toHaveLength(0);
  });
});

describe('POST /api/public/tickets/confirm', () => {
  function pending(email = 'customer@acme.example', priority: 'urgent' | 'low' = 'urgent') {
    const { secret, meta } = newSubmission(email, priority);
    h.ticketRow = { id: TICKET, metadata: { other: 1, [PUBLIC_SUBMISSION_KEY]: meta } };
    return buildConfirmToken(TENANT, TICKET, secret);
  }

  it('attaches the ticket to the matching contact and applies the asked-for priority', async () => {
    const token = pending();
    h.contactRow = { id: 'c-1', companyId: 'co-1' };
    const res = await confirm(token);
    expect(res.status).toBe(200);
    expect(h.updates).toHaveLength(1);
    const set = h.updates[0]!;
    expect(set).toMatchObject({ contactId: 'c-1', companyId: 'co-1', priority: 'urgent' });
    const meta = (set['metadata'] as Record<string, Record<string, unknown>>)[PUBLIC_SUBMISSION_KEY]!;
    expect(meta['verified']).toBe(true);
    expect(meta).not.toHaveProperty('token_hash');
    expect((set['metadata'] as Record<string, unknown>)['other']).toBe(1);
  });

  it('confirms a stranger\'s request without attaching a contact', async () => {
    const token = pending('new@else.example', 'low');
    const res = await confirm(token);
    expect(res.status).toBe(200);
    expect(h.updates[0]).toMatchObject({ contactId: null, priority: 'low' });
  });

  it('404s for a wrong secret, a malformed token, a used link, or a lost race', async () => {
    const token = pending();
    const wrong = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    expect((await confirm(wrong)).status).toBe(404);
    expect((await confirm('garbage')).status).toBe(404);
    h.updateReturns = 0;
    expect((await confirm(token)).status).toBe(404);
    h.ticketRow = { id: TICKET, metadata: { [PUBLIC_SUBMISSION_KEY]: { email: 'x', verified: true, requested_priority: 'low' } } };
    expect((await confirm(token)).status).toBe(404);
  });

  it('requires the CSRF token the confirmation page carries', async () => {
    const token = pending();
    h.csrfDenied = true;
    expect((await confirm(token)).status).toBe(403);
    expect(h.updates).toHaveLength(0);
  });
});

describe('confirmation helpers', () => {
  it('expires the link', () => {
    const past = new Date(Date.now() - 73 * 3600_000);
    const { secret, meta } = newSubmission('a@b.example', 'low', past);
    expect(secretMatches(meta, secret)).toBe(false);
    const fresh = newSubmission('a@b.example', 'low');
    expect(secretMatches(fresh.meta, fresh.secret)).toBe(true);
  });

  it('caps unverified priority at medium', () => {
    expect(['low', 'medium', 'high', 'urgent'].map((p) => unverifiedPriority(p as 'low'))).toEqual(['low', 'medium', 'medium', 'medium']);
  });

  it('parses only tenant.ticket.secret tokens', () => {
    expect(parseConfirmToken(`${TENANT}.${TICKET}.${'a'.repeat(43)}`)).not.toBeNull();
    expect(parseConfirmToken(`${TENANT}.${TICKET}.${'a'.repeat(43)}.x`)).toBeNull();
    expect(parseConfirmToken(`not-a-uuid.${TICKET}.${'a'.repeat(43)}`)).toBeNull();
    expect(parseConfirmToken(42)).toBeNull();
  });
});
