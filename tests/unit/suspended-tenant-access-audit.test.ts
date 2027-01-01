/**
 * Workspace liveness and the 2FA deadline in requireAuth (audit 2026-12-30,
 * findings 3 and 9). Behaviour through requireAuth itself is covered in
 * auth-middleware-require-auth.test.ts; this file pins the rule table.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isTenantInactive, isTrialLapsed, tenantAccessDenial, TRIAL_EXPIRED_FAMILIES, type TenantAccessState,
} from '@/lib/auth/tenant-access';

const ROOT = join(import.meta.dirname!, '../..');
const NOW = Date.parse('2026-12-30T12:00:00Z');
const DAY = 86_400_000;

const live = (over: Partial<TenantAccessState> = {}): TenantAccessState =>
  ({ status: 'active', deletedAt: null, trialEndsAt: null, twoFactor: null, totpEnabled: false, ...over });
const session = { authMethod: 'jwt' as const, isSuperAdmin: false, now: NOW };
const key = { authMethod: 'api_key' as const, isSuperAdmin: false, now: NOW };

async function code(res: Response | null) {
  expect(res?.status).toBe(403);
  return ((await res!.json()) as { error: { code: string } }).error.code;
}

describe('rule helpers', () => {
  it('inactive = suspended, cancelled or soft-deleted', () => {
    expect(isTenantInactive('suspended', null)).toBe(true);
    expect(isTenantInactive('cancelled', null)).toBe(true);
    expect(isTenantInactive('active', new Date())).toBe(true);
    expect(isTenantInactive('active', null)).toBe(false);
    expect(isTenantInactive('trialing', undefined)).toBe(false);
  });

  it('trial lapsed = the page-lock rule', () => {
    expect(isTrialLapsed('trial_expired', null, NOW)).toBe(true);
    expect(isTrialLapsed('trialing', new Date(NOW - DAY), NOW)).toBe(true);
    expect(isTrialLapsed('trialing', new Date(NOW + DAY), NOW)).toBe(false);
    expect(isTrialLapsed('trialing', null, NOW)).toBe(false);
    expect(isTrialLapsed('active', new Date(NOW - DAY), NOW)).toBe(false);
  });

  it('lib/tenant/context.ts uses the same trial rule and the 2FA redirect', () => {
    const src = readFileSync(join(ROOT, 'lib/tenant/context.ts'), 'utf8');
    expect(src).toContain('isTrialLapsed(row.tenant_status, row.trial_ends_at)');
    expect(src).toContain('redirect(TWO_FACTOR_SETUP_PATH)');
  });
});

describe('suspended or deleted workspace', () => {
  it('refuses sessions and keys on data routes, the v1 API and unknown paths', async () => {
    for (const p of ['/api/tenant/contacts', '/api/v1/leads', '/api/v2/deals', '/api/tenant/export']) {
      expect(await code(tenantAccessDenial(live({ status: 'suspended' }), p, session)), p).toBe('TENANT_INACTIVE');
      expect(await code(tenantAccessDenial(live({ deletedAt: new Date() }), p, key)), p).toBe('TENANT_INACTIVE');
    }
  });

  it('a session can still see why and switch workspace; a key cannot', async () => {
    expect(tenantAccessDenial(live({ status: 'suspended' }), '/api/tenant/me', session)).toBeNull();
    expect(tenantAccessDenial(live({ status: 'suspended' }), '/api/tenant/workspace', session)).toBeNull();
    expect(tenantAccessDenial(live({ status: 'suspended' }), '/api/auth/logout', session)).toBeNull();
    expect(await code(tenantAccessDenial(live({ status: 'suspended' }), '/api/tenant/workspace', key))).toBe('TENANT_INACTIVE');
  });

  it('super admins are outside tenant state', () => {
    expect(tenantAccessDenial(live({ status: 'suspended' }), '/api/tenant/contacts', { ...session, isSuperAdmin: true })).toBeNull();
  });
});

describe('expired trial', () => {
  const expired = live({ status: 'trialing', trialEndsAt: new Date(NOW - DAY) });

  it('refuses data APIs', async () => {
    for (const p of ['/api/tenant/contacts', '/api/tenant/ai/draft', '/api/v1/leads', '/api/tenant/automations']) {
      expect(await code(tenantAccessDenial(expired, p, session)), p).toBe('TRIAL_EXPIRED');
    }
  });

  it('keeps billing/upgrade, export and account routes open', () => {
    for (const p of ['/api/tenant/billing/checkout', '/api/tenant/plans', '/api/tenant/modules', '/api/tenant/export', '/api/tenant/me', '/api/auth/logout']) {
      expect(tenantAccessDenial(expired, p, session), p).toBeNull();
    }
    expect(TRIAL_EXPIRED_FAMILIES.has('billing')).toBe(true);
    expect(TRIAL_EXPIRED_FAMILIES.has('export')).toBe(true);
  });

  it('a trial that has not ended is unaffected', () => {
    expect(tenantAccessDenial(live({ status: 'trialing', trialEndsAt: new Date(NOW + DAY) }), '/api/tenant/contacts', session)).toBeNull();
  });
});

describe('2FA required (#5296) re-checked per request', () => {
  const required = (grace: number, since: string) => ({ enforcement: 'required', grace_period_days: grace, required_since: since });

  it('inside the grace period nothing changes', () => {
    const s = live({ twoFactor: required(7, new Date(NOW - DAY).toISOString()) });
    expect(tenantAccessDenial(s, '/api/tenant/contacts', session)).toBeNull();
    expect(tenantAccessDenial(s, '/api/tenant/contacts', key)).toBeNull();
  });

  it('after the deadline a session reaches only the enrollment paths', async () => {
    const s = live({ twoFactor: required(7, new Date(NOW - 8 * DAY).toISOString()) });
    expect(await code(tenantAccessDenial(s, '/api/tenant/contacts', session))).toBe('TWO_FACTOR_ENROLLMENT_REQUIRED');
    expect(await code(tenantAccessDenial(s, '/api/tenant/2fa/backup-codes', session))).toBe('TWO_FACTOR_ENROLLMENT_REQUIRED');
    for (const p of ['/api/tenant/2fa/setup', '/api/tenant/2fa/verify', '/api/auth/logout']) {
      expect(tenantAccessDenial(s, p, session), p).toBeNull();
    }
  });

  it('after the deadline the user\'s keys are refused', async () => {
    const s = live({ twoFactor: required(7, new Date(NOW - 8 * DAY).toISOString()) });
    expect(await code(tenantAccessDenial(s, '/api/tenant/contacts', key))).toBe('TWO_FACTOR_ENROLLMENT_REQUIRED');
    expect(await code(tenantAccessDenial(s, '/api/v1/contacts', key))).toBe('TWO_FACTOR_ENROLLMENT_REQUIRED');
  });

  it('users with TOTP, and policies other than required, are unaffected', () => {
    const past = required(1, new Date(NOW - 8 * DAY).toISOString());
    expect(tenantAccessDenial(live({ twoFactor: past, totpEnabled: true }), '/api/tenant/contacts', session)).toBeNull();
    expect(tenantAccessDenial(live({ twoFactor: { enforcement: 'optional' } }), '/api/tenant/contacts', session)).toBeNull();
    expect(tenantAccessDenial(live({ twoFactor: null }), '/api/tenant/contacts', key)).toBeNull();
  });
});
