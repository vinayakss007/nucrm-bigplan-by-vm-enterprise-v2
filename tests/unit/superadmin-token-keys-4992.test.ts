/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4992 — the token-control API-keys registry has real endpoints, and no verb
 * ever hands the stored secret back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthContext } from '@/lib/auth/middleware';

const USER = '77777777-7777-4777-8777-777777777777';
const KEY_ID = '44444444-4444-4444-8444-444444444444';
const SECRET = 'sk-live-1234567890abcdef';

const H = vi.hoisted(() => ({
  auth: null as unknown,
  inserted: [] as Record<string, unknown>[],
  patches: [] as Record<string, unknown>[],
  projections: [] as Record<string, unknown>[],
  returning: [] as unknown[][],
  selectRows: [] as unknown[],
}));

vi.mock('@/lib/auth/middleware', () => ({ requireAuth: async () => H.auth }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(h: T): T => h }));
vi.mock('@/lib/ai/secrets', () => ({ getEncryptionKey: () => 'k'.repeat(32) }));
vi.mock('@/drizzle/db', () => {
  const updateNode = () => {
    const node: Record<string, unknown> = {
      set: (patch: Record<string, unknown>) => { H.patches.push(patch); return node; },
      where: () => node,
      returning: async () => H.returning.shift() ?? [],
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(undefined).then(resolve),
    };
    return node;
  };
  const db = {
    transaction: async (cb: (t: unknown) => unknown) => cb({ update: updateNode, insert: db.insert }),
    update: updateNode,
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        H.inserted.push(values);
        return { returning: async () => H.returning.shift() ?? [] };
      },
    }),
    select: (fields: Record<string, unknown>) => {
      H.projections.push(fields);
      const chain: Record<string, unknown> = {
        from: () => chain,
        where: () => chain,
        orderBy: async () => H.selectRows,
      };
      return chain;
    },
  };
  return { db };
});

const { GET, POST, PATCH } = await import('@/app/api/superadmin/token-control/keys/route');

function request(method: string, body?: unknown) {
  return new NextRequest('http://localhost/api/superadmin/token-control/keys', {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const superAdmin = { userId: USER, tenantId: null, isSuperAdmin: true, isAdmin: true, roleSlug: 'super_admin', permissions: {} } as unknown as AuthContext;

beforeEach(() => {
  H.auth = superAdmin;
  H.inserted = [];
  H.patches = [];
  H.projections = [];
  H.returning = [];
  H.selectRows = [];
});

describe('GET /api/superadmin/token-control/keys (#4992)', () => {
  it('is super-admin only', async () => {
    H.auth = { ...superAdmin, isSuperAdmin: false };
    expect((await GET(request('GET'))).status).toBe(403);
  });

  it('never projects the encrypted key', async () => {
    H.selectRows = [{ id: KEY_ID, service: 'openai', key_prefix: 'sk-l…cdef' }];
    const res = await GET(request('GET'));
    expect(res.status).toBe(200);
    expect(Object.keys(H.projections[0]!)).not.toContain('encryptedKey');
    expect(JSON.stringify(await res.json())).not.toContain('encrypted');
  });
});

describe('POST /api/superadmin/token-control/keys (#4992)', () => {
  it('stores the secret encrypted, with only a fingerprint readable', async () => {
    H.returning = [[{ id: KEY_ID, service: 'openai', key_prefix: 'sk-l…cdef' }]];
    const res = await POST(request('POST', { service: 'openai', key_name: 'Prod', secret: SECRET }));
    expect(res.status).toBe(201);

    const inserted = H.inserted[0]!;
    expect(inserted['encryptedKey']).not.toBe(SECRET);
    expect(String(inserted['encryptedKey'])).not.toContain(SECRET);
    expect(inserted['keyPrefix']).toBe('sk-l…cdef');
    expect(inserted['createdBy']).toBe(USER);

    const body = JSON.stringify(await res.json());
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain('encryptedKey');
  });

  it('demotes the service\'s previous primary key', async () => {
    H.returning = [[{ id: KEY_ID }]];
    await POST(request('POST', { service: 'openai', key_name: 'Primary', secret: SECRET, is_primary: true }));
    expect(H.patches[0]).toMatchObject({ isPrimary: false });
  });

  it('refuses a short secret with a 400', async () => {
    expect((await POST(request('POST', { service: 'openai', key_name: 'x', secret: 'short' }))).status).toBe(400);
    expect(H.inserted).toEqual([]);
  });

  it('is super-admin only', async () => {
    H.auth = { ...superAdmin, isSuperAdmin: false };
    expect((await POST(request('POST', { service: 'openai', key_name: 'x', secret: SECRET }))).status).toBe(403);
  });
});

describe('PATCH /api/superadmin/token-control/keys (#4992)', () => {
  it('rotates the secret without returning it', async () => {
    H.returning = [[{ id: KEY_ID, key_prefix: 'sk-n…9999' }]];
    const res = await PATCH(request('PATCH', { id: KEY_ID, secret: 'sk-new-9999999999' }));
    expect(res.status).toBe(200);
    expect(H.patches[0]!['encryptedKey']).not.toBe('sk-new-9999999999');
    expect(String(H.patches[0]!['encryptedKey'])).not.toContain('sk-new');
    expect(H.patches[0]!['keyPrefix']).toBe('sk-n…9999');
    expect(JSON.stringify(await res.json())).not.toContain('sk-new');
  });

  it('toggles the key active/inactive', async () => {
    H.returning = [[{ id: KEY_ID, is_active: false }]];
    await PATCH(request('PATCH', { id: KEY_ID, is_active: false }));
    expect(H.patches[0]).toMatchObject({ isActive: false });
  });

  it('refuses an empty change and a malformed id', async () => {
    expect((await PATCH(request('PATCH', { id: KEY_ID }))).status).toBe(400);
    expect((await PATCH(request('PATCH', { id: 'nope', is_active: true }))).status).toBe(400);
  });

  it('answers 404 for a key the update did not match', async () => {
    H.returning = [[]];
    expect((await PATCH(request('PATCH', { id: KEY_ID, is_active: true }))).status).toBe(404);
  });
});
