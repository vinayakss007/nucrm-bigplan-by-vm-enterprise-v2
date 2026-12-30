/**
 * Tenants that switched two_factor.enforcement to 'required' before the
 * login-policy route stamped `required_since` have no start date for the grace
 * period. The first sign-in that evaluates such a policy persists
 * required_since = now() (one idempotent UPDATE inside the tenant's context)
 * and the grace period runs from there, instead of locking every member out.
 *
 * The SQL itself was run against the scratch Postgres as a non-superuser role:
 * it stamps once, a second run updates 0 rows, and without the tenant pin the
 * 0152 trigger refuses it ("tenant update outside active workspace").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({
  stored: undefined as unknown,
  member: true,
  sql: [] as string[],
  guc: 'request-tenant' as string,
  stampedAt: '2026-06-15T00:00:00.000Z',
}));

/** Renders a drizzle `sql` chunk well enough to assert on its text and params. */
function render(q: unknown): string {
  const chunks = (q as { queryChunks?: unknown[] }).queryChunks ?? [];
  return chunks.map((c) => {
    if (typeof c === 'string') return c;
    const v = (c as { value?: unknown }).value;
    if (Array.isArray(v)) return v.join('');
    return String(v ?? (c as { name?: string }).name ?? '?');
  }).join('');
}

function makeTx() {
  return {
    execute: async (q: unknown) => {
      const text = render(q).replace(/\s+/g, ' ').trim();
      H.sql.push(text);
      if (text.startsWith("SELECT current_setting('app.current_tenant'")) return { rows: [{ prev: H.guc }] };
      const pin = /set_config\('app.current_tenant', (\S+), true\)/.exec(text);
      if (pin) { H.guc = pin[1]!; return { rows: [] }; }
      if (text.startsWith('UPDATE tenants')) {
        expect(H.guc, 'the UPDATE runs with the tenant pinned').toBe('tenant-1');
        const tf = ((H.stored as Record<string, Record<string, Record<string, unknown>>>)?.['login_policy']?.['two_factor']) ?? {};
        if (tf['enforcement'] === 'required' && tf['required_since'] === undefined) tf['required_since'] = H.stampedAt;
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${text}`);
    },
    select: (fields: Record<string, unknown>) => {
      const b: Record<string, unknown> = {};
      for (const k of ['from', 'innerJoin', 'where', 'orderBy']) b[k] = () => b;
      b.limit = async () => {
        if ('tenantId' in fields) return H.member ? [{ tenantId: 'tenant-1', settings: structuredClone(H.stored) }] : [];
        return [{ settings: structuredClone(H.stored) }];
      };
      return b;
    },
  };
}

vi.mock('@/lib/db/rls', () => ({
  isMockClient: (c: { execute?: unknown }) => typeof c?.execute !== 'function',
  withUserContext: async (_id: string, fn: (tx: unknown) => unknown) => fn(makeTx()),
}));

const user = { id: 'user-1', totpEnabled: false, isSuperAdmin: false };
const legacy = (grace: number) => ({ login_policy: { two_factor: { enforcement: 'required', grace_period_days: grace } } });

describe('a legacy "required" policy without required_since', () => {
  beforeEach(() => {
    H.sql = [];
    H.guc = 'request-tenant';
    H.member = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(H.stampedAt));
  });

  it('stamps required_since on the first evaluation and grants the grace period', async () => {
    H.stored = legacy(7);
    const { signInTwoFactorStatus } = await import('@/lib/auth/two-factor-policy');
    const status = await signInTwoFactorStatus(user);
    expect(status).toEqual({ applies: true, enroll: false, deadline: new Date('2026-06-22T00:00:00.000Z') });
    expect((H.stored as ReturnType<typeof legacy>).login_policy.two_factor).toMatchObject({ required_since: H.stampedAt });

    const update = H.sql.find((s) => s.startsWith('UPDATE tenants'))!;
    expect(update).toContain("jsonb_set( settings, '{login_policy,two_factor,required_since}'");
    expect(update).toContain("settings #>> '{login_policy,two_factor,enforcement}' = 'required'");
    expect(update, 'only while the key is still absent').toContain("settings #> '{login_policy,two_factor,required_since}' IS NULL");
    expect(update).toContain('WHERE id = tenant-1');
    expect(H.guc, "the caller's tenant context is restored").toBe('request-tenant');
  });

  it('later evaluations keep the first stamp and issue no UPDATE', async () => {
    H.stored = legacy(7);
    const { signInTwoFactorStatus } = await import('@/lib/auth/two-factor-policy');
    await signInTwoFactorStatus(user);
    H.sql = [];
    vi.setSystemTime(new Date('2026-06-20T00:00:00.000Z'));
    expect((await signInTwoFactorStatus(user)).enroll).toBe(false);
    expect(H.sql).toEqual([]);
    vi.setSystemTime(new Date('2026-06-22T00:00:00.000Z'));
    expect((await signInTwoFactorStatus(user)).enroll, 'grace over: enrollment').toBe(true);
  });

  it('grace_period_days 0 still enforces at once (and the stamp is written)', async () => {
    H.stored = legacy(0);
    const { loginRequiresTwoFactorEnrollment } = await import('@/lib/auth/two-factor-policy');
    expect(await loginRequiresTwoFactorEnrollment(user)).toBe(true);
    expect(H.sql.some((s) => s.startsWith('UPDATE tenants'))).toBe(true);
  });

  it('touches nothing for a stamped, optional or off policy, a TOTP user or a super admin', async () => {
    const { signInTwoFactorStatus } = await import('@/lib/auth/two-factor-policy');
    for (const stored of [
      { login_policy: { two_factor: { enforcement: 'required', grace_period_days: 7, required_since: '2026-06-01T00:00:00.000Z' } } },
      { login_policy: { two_factor: { enforcement: 'optional', grace_period_days: 7 } } },
      { login_policy: { two_factor: { enforcement: 'off' } } },
      {},
    ]) {
      H.stored = stored;
      await signInTwoFactorStatus(user);
    }
    H.stored = legacy(7);
    await signInTwoFactorStatus({ ...user, totpEnabled: true });
    await signInTwoFactorStatus({ ...user, isSuperAdmin: true });
    expect(H.sql).toEqual([]);
  });

  it('a user with no active membership gets no decision and no write', async () => {
    H.stored = legacy(7);
    H.member = false;
    const { signInTwoFactorStatus } = await import('@/lib/auth/two-factor-policy');
    expect((await signInTwoFactorStatus(user)).applies).toBe(false);
    expect(H.sql).toEqual([]);
  });
});
