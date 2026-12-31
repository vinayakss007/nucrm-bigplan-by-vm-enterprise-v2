/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * PATCH /api/user/profile switched users.email at once, with no current
 * password and no confirmation, so any session could move the account to an
 * address its holder controls. Now the change needs the current password (or
 * a fresh SSO sign-in for a password-less account), is stored as pending,
 * mails the new and old addresses, and applies only at
 * POST /api/user/profile/confirm-email, which also revokes the other sessions.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { NextRequest, NextResponse } from 'next/server';

const H = vi.hoisted(() => ({
  user: null as null | Record<string, unknown>,
  taken: null as null | { id: string },
  session: null as null | { createdAt: Date },
  sso: null as null | { id: string },
  sets: [] as Array<Record<string, unknown>>,
  deletes: [] as unknown[],
  mails: [] as Array<{ to: string; subject: string; html: string }>,
  claimWins: true,
}));

function fakeTx() {
  const select = (fields?: Record<string, unknown>) => {
    let table = '';
    const resolve = (): unknown[] => {
      if (table === 'users') {
        if (fields && Object.keys(fields).length === 1 && 'id' in fields) return H.taken ? [H.taken] : [];
        return H.user ? [H.user] : [];
      }
      if (table === 'sessions') return H.session ? [H.session] : [];
      if (table === 'sso_sessions') return H.sso ? [H.sso] : [];
      return [];
    };
    const b: Record<string, unknown> = {};
    b['from'] = (t: object) => { table = getTableName(t as never); return b; };
    b['where'] = () => b;
    b['limit'] = () => Promise.resolve(resolve());
    return b;
  };
  const update = () => ({
    set: (values: Record<string, unknown>) => {
      H.sets.push(values);
      return {
        where: () => ({
          returning: async () => {
            if (!H.claimWins) return [];
            const email = typeof values['email'] === 'string' ? values['email'] : H.user?.['email'];
            return [{ id: 'u1', email, full_name: 'Ann' }];
          },
        }),
      };
    },
  });
  const del = () => ({ where: async (cond: unknown) => { H.deletes.push(cond); } });
  return { select, update, delete: del };
}

vi.mock('@/drizzle/db', () => ({ db: fakeTx() }));
vi.mock('@/lib/db/rls', () => ({
  withTenantContext: async (_t: string, _u: string, fn: (tx: unknown) => unknown) => fn(fakeTx()),
  withUserContext: async (_u: string, fn: (tx: unknown) => unknown) => fn(fakeTx()),
}));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: async () => ({ userId: 'u1', tenantId: 't1' }),
  requireCsrf: () => null,
}));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/api/concurrency', () => ({ concurrencyGuard: async () => null }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => undefined }));
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }));
vi.mock('@/lib/auth/session', () => ({
  verifyPassword: async (pw: string, hash: string) => hash === `hash:${pw}`,
  hashToken: async (t: string) => `th:${t}`,
}));
vi.mock('@/lib/email/service', () => ({
  sendEmail: async (m: { to: string; subject: string; html: string }) => { H.mails.push(m); return { success: true }; },
}));

import {
  hashEmailChangeToken, isRecentSsoSession, newPendingEmailChange, pendingEmailChangeAccepts, readPendingEmailChange,
  SSO_REAUTH_WINDOW_MINUTES,
} from '@/lib/auth/email-change';

interface Body {
  ok?: boolean;
  email?: string;
  error?: { code?: string };
  user?: { email?: string };
  email_change?: { pending?: boolean; email?: string; confirmation_sent?: boolean };
}

const passwordUser = { email: 'ann@old.test', passwordHash: 'hash:secret', fullName: 'Ann', metadata: {} };

beforeEach(() => {
  H.user = { ...passwordUser };
  H.taken = null;
  H.session = null;
  H.sso = null;
  H.sets = [];
  H.deletes = [];
  H.mails = [];
  H.claimWins = true;
});

const req = (url: string, method: string, body: unknown, cookie = 'nucrm_session=current-token') =>
  new NextRequest(url, { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });

const patch = async (body: unknown) => {
  const { PATCH } = await import('@/app/api/user/profile/route');
  const res = await (PATCH as (r: NextRequest) => Promise<NextResponse>)(req('https://app.test/api/user/profile', 'PATCH', body));
  return { status: res.status, json: await res.json() as Body };
};

const confirm = async (token: string) => {
  const { POST } = await import('@/app/api/user/profile/confirm-email/route');
  const res = await (POST as (r: NextRequest) => Promise<NextResponse>)(req('https://app.test/api/user/profile/confirm-email', 'POST', { token }));
  return { status: res.status, json: await res.json() as Body };
};

const emailSwitched = () => H.sets.some((s) => 'email' in s);

describe('pending email change helpers', () => {
  it('stores only the token hash and redeems the token until it expires', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    const { token, pending } = newPendingEmailChange('new@x.test', now);
    expect(pending.token_hash).toBe(hashEmailChangeToken(token));
    expect(JSON.stringify(pending)).not.toContain(token);
    expect(pendingEmailChangeAccepts(pending, token, now)).toBe(true);
    expect(pendingEmailChangeAccepts(pending, 'other', now)).toBe(false);
    expect(pendingEmailChangeAccepts(pending, token, new Date('2027-01-02T00:00:01Z'))).toBe(false);
    expect(readPendingEmailChange({ pending_email_change: pending })).toEqual(pending);
    expect(readPendingEmailChange({})).toBeNull();
  });

  it('an SSO-only re-auth is a session from SSO created within the window', () => {
    const now = new Date('2027-01-01T00:10:00Z');
    const fresh = new Date(now.getTime() - (SSO_REAUTH_WINDOW_MINUTES - 1) * 60_000);
    const stale = new Date(now.getTime() - (SSO_REAUTH_WINDOW_MINUTES + 1) * 60_000);
    expect(isRecentSsoSession({ sessionCreatedAt: fresh, fromSso: true, now })).toBe(true);
    expect(isRecentSsoSession({ sessionCreatedAt: stale, fromSso: true, now })).toBe(false);
    expect(isRecentSsoSession({ sessionCreatedAt: fresh, fromSso: false, now })).toBe(false);
    expect(isRecentSsoSession({ sessionCreatedAt: null, fromSso: true, now })).toBe(false);
  });
});

describe('PATCH /api/user/profile email change', () => {
  it('refuses without the current password and changes nothing', async () => {
    const res = await patch({ email: 'mallory@evil.test' });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('CURRENT_PASSWORD_REQUIRED');
    expect(H.sets).toEqual([]);
    expect(H.mails).toEqual([]);
  });

  it('refuses a wrong current password', async () => {
    const res = await patch({ email: 'mallory@evil.test', current_password: 'guess' });
    expect(res.status).toBe(401);
    expect(H.sets).toEqual([]);
  });

  it('with the password: records the change as pending, keeps the old email, mails both addresses', async () => {
    const res = await patch({ email: 'Ann@New.test', current_password: 'secret' });
    expect(res.status).toBe(200);
    expect(res.json.email_change).toMatchObject({ pending: true, email: 'ann@new.test', confirmation_sent: true });
    expect(res.json.user?.email).toBe('ann@old.test');
    expect(emailSwitched()).toBe(false);
    expect(H.sets[0]).not.toHaveProperty('emailVerified');
    const meta = new PgDialect().sqlToQuery(H.sets[0]!['metadata'] as SQL);
    expect(meta.sql).toContain('jsonb_set');
    expect(meta.params).toContain('{pending_email_change}');
    const stored = JSON.parse(String(meta.params.find((p) => typeof p === 'string' && p.includes('token_hash'))));
    expect(stored.email).toBe('ann@new.test');

    const [toNew, toOld] = H.mails;
    expect(toNew?.to).toBe('ann@new.test');
    const link = /https:\/\/app\.test\/tenant\/settings\/profile\/confirm-email\?token=([0-9a-f]{64})/.exec(toNew?.html ?? '');
    expect(link).not.toBeNull();
    expect(stored.token_hash).toBe(hashEmailChangeToken(link![1]!));
    expect(toOld?.to).toBe('ann@old.test');
    expect(toOld?.html).toContain('ann@new.test');
    expect(toOld?.html).not.toContain(link![1]!);
  });

  it('still answers 409 for an address in use', async () => {
    H.taken = { id: 'someone-else' };
    const res = await patch({ email: 'taken@x.test', current_password: 'secret' });
    expect(res.status).toBe(409);
    expect(H.mails).toEqual([]);
  });

  it('an SSO-only account needs a session an SSO sign-in created just now', async () => {
    H.user = { ...passwordUser, passwordHash: null };
    H.session = { createdAt: new Date(Date.now() - 60 * 60_000) };
    H.sso = { id: 's' };
    expect((await patch({ email: 'ann@new.test' })).status).toBe(403);

    H.session = { createdAt: new Date(Date.now() - 60_000) };
    H.sso = null;
    expect((await patch({ email: 'ann@new.test' })).status).toBe(403);

    H.sso = { id: 's' };
    const ok = await patch({ email: 'ann@new.test' });
    expect(ok.status).toBe(200);
    expect(ok.json.email_change?.pending).toBe(true);
    expect(emailSwitched()).toBe(false);
  });

  it('other profile fields still save without any password', async () => {
    const res = await patch({ first_name: 'Annie' });
    expect(res.status).toBe(200);
    expect(H.sets[0]).toMatchObject({ fullName: 'Annie' });
    expect(H.mails).toEqual([]);
  });
});

describe('POST /api/user/profile/confirm-email', () => {
  const withPending = (email = 'ann@new.test') => {
    const { token, pending } = newPendingEmailChange(email);
    H.user = { ...passwordUser, metadata: { pending_email_change: pending } };
    return token;
  };

  it('a wrong or missing pending token changes nothing', async () => {
    withPending();
    expect((await confirm('not-the-token')).status).toBe(400);
    H.user = { ...passwordUser };
    expect((await confirm('anything')).status).toBe(400);
    expect(H.sets).toEqual([]);
    expect(H.deletes).toEqual([]);
  });

  it('switches the email, clears the pending change, revokes the other sessions only', async () => {
    const token = withPending();
    const res = await confirm(token);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, email: 'ann@new.test' });
    expect(H.sets[0]).toMatchObject({ email: 'ann@new.test', emailVerified: true });
    const clear = new PgDialect().sqlToQuery(H.sets[0]!['metadata'] as SQL);
    expect(clear.sql).toContain(' - ');
    expect(clear.params).toContain('pending_email_change');

    expect(H.deletes).toHaveLength(1);
    const del = new PgDialect().sqlToQuery(H.deletes[0] as SQL);
    expect(del.sql).toContain('<>');
    expect(del.params).toEqual(expect.arrayContaining(['u1', 'th:current-token']));
  });

  it('a lost claim (link already used) revokes nothing', async () => {
    const token = withPending();
    H.claimWins = false;
    expect((await confirm(token)).status).toBe(400);
    expect(H.deletes).toEqual([]);
  });
});
