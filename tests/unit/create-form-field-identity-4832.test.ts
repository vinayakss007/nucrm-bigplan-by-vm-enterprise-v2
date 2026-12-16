/**
 * #4832 — Forms page "New Form" dialog: it posts `{ key, label, type, required }`
 * fields (the legacy/builder shape) while `createFormSchema` requires an `id` on
 * every field, so `POST /api/tenant/forms` has always answered
 * `400 {"error":"Validation failed","details":[{"field":"fields.0.id", ...}]}`.
 *
 * The rest of the form stack already treats both shapes as first-class
 * (`lib/forms/field-shape.ts`, #2287): the public form render, the submit
 * endpoint and the embed widget all normalize `key ?? id ?? name`. The create
 * boundary was the one consumer that did not, so this file posts the page's
 * payload through the real route with the real schema.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { state, db } = vi.hoisted(() => {
  const state = { inserts: [] as Array<Record<string, unknown>> };

  /** Awaitable chain whose terminal call resolves `rows`. */
  function chain(rows: () => unknown[]) {
    const self: Record<string, unknown> = {};
    for (const m of ['from', 'where', 'innerJoin', 'orderBy', 'limit', 'offset']) self[m] = () => self;
    self['then'] = (res: (v: unknown) => unknown) => Promise.resolve(rows()).then(res);
    return self;
  }

  return {
    state,
    db: {
      select: () => chain(() => [{ count: 0 }]),
      query: { forms: { findMany: async () => [] } },
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          state.inserts.push(row);
          const p = Promise.resolve([{ id: 'row-1', ...row }]) as
            Promise<unknown> & { returning?: () => Promise<unknown> };
          p.returning = () => p;
          return p;
        },
      }),
    },
  };
});

vi.mock('@/drizzle/db', () => ({ db }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    tenantId: 'a1111111-1111-4111-8111-111111111111',
    userId: 'member-1',
    isSuperAdmin: false,
    isAdmin: true,
  })),
  requireModule: vi.fn(async () => null),
}));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => undefined) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <H,>(handler: H): H => handler }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/usage/middleware', () => ({ checkLimit: vi.fn(async () => null) }));

import { createFormSchema } from '@/lib/api/schemas';
import { POST } from '@/app/api/tenant/forms/route';

const request = (body: unknown) =>
  new Request('http://localhost/api/tenant/forms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;

/**
 * The dialog's state, copied from `app/tenant/forms/page.tsx` (`useState` and
 * `addField`): the three starter fields plus one field added by hand. The page
 * keeps `key` only - `id` is what the API asks for and what it never sent.
 */
const QUICK_CREATE_FORM = {
  name: 'Contact us',
  description: '',
  fields: [
    { key: 'first_name', label: 'First Name', type: 'text', required: true },
    { key: 'email', label: 'Email', type: 'email', required: true },
    { key: 'message', label: 'Message', type: 'textarea', required: false },
    { key: 'field_1700000000000', label: 'New Field', type: 'text', required: false },
  ],
  settings: { success_message: 'Thank you! We will be in touch.', notify_email: '' },
};

beforeEach(() => {
  state.inserts = [];
});

describe('createFormSchema accepts both stored field shapes', () => {
  it('accepts the key-shaped fields the Forms page posts, and gives each an id', () => {
    const parsed = createFormSchema.safeParse(QUICK_CREATE_FORM);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.fields.map((f) => f.id)).toEqual([
      'first_name',
      'email',
      'message',
      'field_1700000000000',
    ]);
  });

  it('keeps the id of an API-shaped field', () => {
    const parsed = createFormSchema.parse({
      name: 'Demo',
      fields: [{ id: 'email', label: 'Email', type: 'email' }],
    });
    expect(parsed.fields[0]?.id).toBe('email');
  });

  it('still refuses a field with no identity at all', () => {
    expect(
      createFormSchema.safeParse({ name: 'Demo', fields: [{ label: 'X', type: 'text' }] }).success,
    ).toBe(false);
  });

  it.each([
    ['attribute terminator', 'a" onmouseover="pwned()'],
    ['tag closer', 'bad"><img src=x>'],
    ['whitespace', 'my field'],
    ['over the length cap', 'f'.repeat(65)],
    ['empty', ''],
  ])('applies #3296’s id rule to key too: rejects %s', (_label, key) => {
    // The embed widget resolves `key` first and interpolates it into id=/for=,
    // so a key that would be refused as an id must be refused as a key.
    expect(
      createFormSchema.safeParse({ name: 'Demo', fields: [{ key, label: 'X', type: 'text' }] })
        .success,
    ).toBe(false);
  });

  it('rejects duplicate identities across mixed shapes', () => {
    const parsed = createFormSchema.safeParse({
      name: 'Demo',
      fields: [
        { id: 'email', label: 'Email', type: 'email' },
        { id: '1', key: 'email', label: 'Email again', type: 'email' },
      ],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message)).toContain('Duplicate field IDs are not allowed');
    }
  });
});

describe('POST /api/tenant/forms with the New Form dialog’s body', () => {
  it('creates the form instead of answering 400 Validation failed', async () => {
    const res = await POST(request(QUICK_CREATE_FORM));
    expect(res.status).toBe(201);
    expect(state.inserts).toHaveLength(1);
    const stored = state.inserts[0]?.fields as Array<{ id?: string; key?: string }>;
    expect(stored.map((f) => f.id)).toEqual(['first_name', 'email', 'message', 'field_1700000000000']);
    // the submitted-data key the page already chose is preserved
    expect(stored.map((f) => f.key)).toEqual(['first_name', 'email', 'message', 'field_1700000000000']);
  });
});
