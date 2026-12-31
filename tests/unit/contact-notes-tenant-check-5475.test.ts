import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// #5475: a caller WITH contacts.view_all must still get 404 for a contact id
// that does not exist in their workspace (the check used to be skipped for them).
let contactRows: unknown[] = [];
const insertSpy = vi.fn();

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({
    userId: 'u-admin', tenantId: 't-b', roleSlug: 'admin',
    permissions: { 'contacts.view': true, 'contacts.edit': true, 'contacts.view_all': true },
    isAdmin: true, isSuperAdmin: false,
  })),
  requirePerm: vi.fn(() => null),
  can: vi.fn((ctx: { permissions: Record<string, boolean> }, p: string) => ctx.permissions[p] === true),
}));

function chain(rows: unknown[]) {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'orderBy', 'leftJoin', 'innerJoin']) b[m] = () => b;
  b.limit = async () => rows;
  b.then = (res: (v: unknown) => unknown) => Promise.resolve(rows).then(res);
  return b;
}

vi.mock('@/drizzle/db', () => ({
  db: {
    select: vi.fn(() => chain(contactRows)),
    insert: vi.fn(() => { insertSpy(); return { values: () => ({ returning: async () => [{ id: 'n1' }] }) }; }),
    update: vi.fn(() => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) })),
    transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn({
      insert: () => { insertSpy(); return { values: () => ({ returning: async () => [{ id: 'n1' }] }) }; },
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
      select: () => chain(contactRows),
    })),
  },
}));

beforeEach(() => { contactRows = []; insertSpy.mockClear(); });

describe('#5475 contact notes POST checks the contact exists in the caller workspace', () => {
  it('answers 404 to a view_all caller for an id that is not in their workspace, and writes nothing', async () => {
    const { POST } = await import('@/app/api/tenant/contacts/[id]/notes/route');
    const req = new NextRequest('http://x/api/tenant/contacts/c-foreign/notes', {
      method: 'POST', body: JSON.stringify({ content: 'injected' }), headers: { 'content-type': 'application/json' },
    });
    const res = await POST(req, { params: Promise.resolve({ id: '0a750b9d-c105-4a96-8a6f-3b66d2a5d73f' }) });
    expect(res.status).toBe(404);
    expect(insertSpy).not.toHaveBeenCalled();
  });
});
