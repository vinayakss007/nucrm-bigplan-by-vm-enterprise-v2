/**
 * The token endpoint minted a token from an authorization code without ever
 * comparing the code's `client_id`, and rotated a refresh token without comparing
 * the token's `client_id` — even though `authorize` writes the binding onto the
 * code row and `revoke` filters on it in all four of its deletes. So any client
 * that could present its own valid secret could redeem another client's code and
 * keep another client's refresh token alive (RFC 6749 §4.1.3).
 *
 * The two lookups are pinned here by their rendered SQL, because the binding lives
 * entirely in a WHERE clause: nothing else about the response changes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQL } from 'drizzle-orm';
import type { NextRequest } from 'next/server';

const CLIENT_A_INTERNAL = '11111111-1111-4111-8111-111111111111';
const CLIENT_SECRET = 'super-secret-value-1';

const harness = vi.hoisted(() => {
  const state = {
    rows: {} as Record<string, Record<string, unknown>[]>,
    whereQueries: [] as { sql: string; params: unknown[] }[],
    // #3075: the code-consumption UPDATE and the refresh-token DELETE are now
    // conditional claims with RETURNING; tests set this to [] to simulate a
    // concurrent redemption that won the claim first.
    claimRows: [{ id: 'code-1', userId: 'user-1', scope: 'crm:read' }] as Record<string, unknown>[],
    // Every `insert(...).values(v)` the route ran, with the values it was handed.
    // #3225 removed the INSERT's `.returning()` (RETURNING is filtered by the table's
    // SELECT policies, so the route returns what it generated rather than reading it
    // back), which means the only way to check the response names the stored row is to
    // look at the row.
    inserts: [] as Record<string, unknown>[],
  };
  const inject = { render: null as null | ((f: SQL) => { sql: string; params: unknown[] }) };

  const makeSelectChain = () => {
    let captured: SQL | null = null;
    const chain: Record<string, unknown> = {};
    const finalize = async () => {
      if (!captured || !inject.render) return [];
      const q = inject.render(captured);
      state.whereQueries.push(q);
      const table = /"([a-z_]+)"\./.exec(q.sql)?.[1] ?? '';
      return state.rows[table] ?? [];
    };
    chain.from = () => chain;
    chain.where = (f: SQL) => { captured = f; return chain; };
    chain.limit = () => Promise.resolve(finalize());
    return chain;
  };

  // One builder shared by the bare `db` handle and the transaction handle. #3075
  // made the redemption a conditional claim, and the pre-auth RLS work (#3102)
  // wraps the code lookup in `withAuthLookupContext`, which runs the SELECT on
  // the *transaction* handle rather than on `db`. A tx that could only write made
  // that lookup throw, so the select builder has to live here too.
  const writeChain = () => {
    const chain: Record<string, unknown> = {};
    chain.set = () => chain;
    chain.where = (f: SQL) => {
      if (inject.render) state.whereQueries.push(inject.render(f));
      return chain;
    };
    chain.returning = () => Promise.resolve(state.claimRows);
    return chain;
  };

  const insertChain = () => ({
    values: (v: Record<string, unknown>) => {
      state.inserts.push(v);
      return {
        returning: () => Promise.resolve([{ accessToken: 'at-new', refreshToken: 'rt-new', scope: 'crm:read' }]),
      };
    },
  });

  const tx = () => ({
    select: () => makeSelectChain(),
    update: writeChain,
    delete: writeChain,
    insert: insertChain,
  });

  const db = { ...tx(), transaction: async (cb: (t: Record<string, unknown>) => Promise<unknown>) => cb(tx()) };

  return { state, inject, db };
});

vi.mock('@/drizzle/db', () => ({ db: harness.db }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => null }));
vi.mock('@/lib/errors-server', () => ({ logError: async () => undefined }));

import { PgDialect } from 'drizzle-orm/pg-core';
import { POST } from '@/app/api/auth/oauth/token/route';

const dialect = new PgDialect();
harness.inject.render = (f: SQL) => {
  const q = dialect.sqlToQuery(f);
  return { sql: q.sql, params: q.params };
};

function post(fields: Record<string, string>) {
  const body = new URLSearchParams(fields).toString();
  const req = new Request('http://localhost/api/auth/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  }) as unknown as NextRequest;
  return POST(req);
}

const CREDENTIALS = {
  client_id: 'cid-a',
  client_secret: CLIENT_SECRET,
};

function whereFor(table: string) {
  return harness.state.whereQueries.filter((q) => q.sql.includes(`"${table}"`));
}

describe('POST /api/auth/oauth/token — client binding (RFC 6749 §4.1.3)', () => {
  beforeEach(() => {
    harness.state.whereQueries = [];
    harness.state.inserts = [];
    harness.state.claimRows = [{ id: 'code-1', userId: 'user-1', scope: 'crm:read' }];
    harness.state.rows = {
      oauth_clients: [{ id: CLIENT_A_INTERNAL, clientSecret: CLIENT_SECRET }],
      oauth_codes: [],
      oauth_tokens: [],
    };
  });

  it('restricts the code lookup to the authenticating client', async () => {
    await post({ ...CREDENTIALS, grant_type: 'authorization_code', code: 'c-1' });

    const codes = whereFor('oauth_codes');
    expect(codes).toHaveLength(1);
    expect(codes[0].sql).toContain('"oauth_codes"."client_id"');
    expect(codes[0].params).toContain(CLIENT_A_INTERNAL);
  });

  it('restricts the refresh-token lookup to the client that minted it', async () => {
    await post({ ...CREDENTIALS, grant_type: 'refresh_token', refresh_token: 'rt-1' });

    const tokens = whereFor('oauth_tokens');
    expect(tokens).toHaveLength(1);
    expect(tokens[0].sql).toContain('"oauth_tokens"."client_id"');
    expect(tokens[0].params).toContain(CLIENT_A_INTERNAL);
  });

  it('rejects a redirect_uri that differs from the authorization request', async () => {
    harness.state.rows.oauth_codes = [{
      id: 'code-1',
      userId: 'user-1',
      redirectUri: 'https://good.example/callback',
      scope: 'crm:read',
      usedAt: null,
    }];

    const res = await post({
      ...CREDENTIALS,
      grant_type: 'authorization_code',
      code: 'c-1',
      redirect_uri: 'https://evil.example/steal',
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_grant' });
    // Never reached the insert: the transaction helper records nothing, and the
    // only writes are the usedAt update and the token insert inside it.
    expect(whereFor('oauth_tokens')).toEqual([]);
  });

  it('still accepts an exchange that sends no redirect_uri', async () => {
    harness.state.rows.oauth_codes = [{
      id: 'code-1',
      userId: 'user-1',
      redirectUri: 'https://good.example/callback',
      scope: 'crm:read',
      usedAt: null,
    }];

    const res = await post({ ...CREDENTIALS, grant_type: 'authorization_code', code: 'c-1' });

    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    // #3225: the minted pair is generated before the INSERT and never read back, so
    // the assertion that matters is that the response and the stored row are the same
    // token — not that either equals a fixture string.
    expect(body.token_type).toBe('Bearer');
    expect(body.scope).toBe('crm:read');
    // #4498: the response carries the raw minted tokens; the stored row
    // carries their SHA-256 digests (never the raw values).
    const { createHash } = await import('crypto');
    const digest = (v: unknown) => createHash('sha256').update(String(v)).digest('hex');
    expect(harness.state.inserts[0]?.accessToken).toBe(digest(body.access_token));
    expect(harness.state.inserts[0]?.refreshToken).toBe(digest(body.refresh_token));
    expect(harness.state.inserts[0]?.accessToken).not.toBe(body.access_token);
    expect(typeof body.access_token).toBe('string');
    expect(body.access_token).not.toBe(body.refresh_token);
  });

  it('still rejects a mismatched client secret before any grant lookup', async () => {
    const res = await post({
      client_id: 'cid-a',
      client_secret: `${CLIENT_SECRET}x`,
      grant_type: 'authorization_code',
      code: 'c-1',
    });

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'invalid_client' });
    expect(whereFor('oauth_codes')).toEqual([]);
  });
});
