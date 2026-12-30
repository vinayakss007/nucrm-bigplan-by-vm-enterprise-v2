import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regression: the `modules` registry is a global catalogue whose RLS INSERT policy is
 * super-admin only (evaluated even for ON CONFLICT DO NOTHING). A tenant-initiated install
 * must therefore READ the registry and write only `tenant_modules`; inserting into `modules`
 * made every "enable module" click fail with "Failed query: insert into modules".
 */
const inserted: unknown[] = [];
let registryRows: Array<{ id: string }> = [{ id: 'sales-quotes' }];

vi.mock('@/drizzle/db', () => {
  const tx = {
    select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: async () => registryRows }) }) })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(() => {
        inserted.push(table);
        return { onConflictDoNothing: vi.fn(), onConflictDoUpdate: vi.fn() };
      }),
    })),
  };
  return { db: { transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)) } };
});

vi.mock('@/drizzle/schema/modules', () => ({
  modules: { _table: 'modules', id: 'id' },
  tenantModules: { _table: 'tenantModules', tenantId: 't', moduleId: 'm', deletedAt: 'd' },
}));

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

describe('ModuleRegistry.install under tenant RLS', () => {
  beforeEach(() => {
    inserted.length = 0;
    registryRows = [{ id: 'sales-quotes' }];
    vi.resetModules();
  });

  it('writes only tenant_modules, never the global modules registry', async () => {
    const { ModuleRegistry } = await import('@/lib/modules/registry');
    vi.spyOn(ModuleRegistry, 'checkPlanGate').mockResolvedValue({ ok: true });
    vi.spyOn(ModuleRegistry, 'checkAddonEntitlement').mockResolvedValue({ ok: true });
    const { modules, tenantModules } = await import('@/drizzle/schema/modules');
    const res = await ModuleRegistry.install('tenant-1', 'sales-quotes', 'user-1');
    expect(res.ok).toBe(true);
    expect(inserted).toContain(tenantModules);
    expect(inserted).not.toContain(modules);
  });

  it('returns a clear error (and writes nothing) when the module is missing from the registry', async () => {
    registryRows = [];
    const { ModuleRegistry } = await import('@/lib/modules/registry');
    vi.spyOn(ModuleRegistry, 'checkPlanGate').mockResolvedValue({ ok: true });
    vi.spyOn(ModuleRegistry, 'checkAddonEntitlement').mockResolvedValue({ ok: true });
    const res = await ModuleRegistry.install('tenant-1', 'sales-quotes', 'user-1');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not in the registry/);
    expect(inserted).toHaveLength(0);
  });
});
