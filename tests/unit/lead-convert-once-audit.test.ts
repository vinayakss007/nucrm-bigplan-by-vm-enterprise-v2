/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder3 #11: a second conversion of a lead answers 409 with the first
 * conversion's contact and deal ids. The concurrency proof (two conversions at
 * once, one deal) is tests/integration/lead-convert-once-audit.test.ts; this
 * pins the route's answer and that the core locks the lead in its transaction.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: <T>(fn: T) => fn }));
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: vi.fn(async () => ({ userId: 'u1', tenantId: 't1', permissions: { 'leads.edit': true, 'leads.view_all': true }, isAdmin: false, isSuperAdmin: false })),
  can: () => true,
}));
vi.mock('@/lib/api/owner-scope', () => ({ ownerScope: () => undefined }));
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldWrite: vi.fn(async () => ({ stripped: [] })),
  attachStrippedFields: (body: unknown) => body,
}));
vi.mock('@/lib/usage/middleware', () => ({
  checkLimit: vi.fn(async () => null), limitsEnforce: () => false, planLimitReachedResponse: vi.fn(),
}));
vi.mock('@/lib/leads/convert', () => ({
  convertLeadCore: vi.fn(async () => ({ ok: false, reason: 'already_converted', contactId: 'c-1', dealId: 'd-1' })),
}));

import { POST } from '@/app/api/tenant/leads/[id]/convert/route';

describe('converting an already converted lead (finder3 #11)', () => {
  it('answers 409 with the existing contact and deal ids', async () => {
    const req = new NextRequest(new URL('http://localhost/api/tenant/leads/l-1/convert'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ create_deal: true }),
    });
    const res = await POST(req, { params: Promise.resolve({ id: 'l-1' }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ contact_id: 'c-1', deal_id: 'd-1' });
  });

  it('the core claims the lead FOR UPDATE as its transaction\'s first statement', () => {
    const core = readFileSync(join(process.cwd(), 'lib/leads/convert.ts'), 'utf8');
    const claim = readFileSync(join(process.cwd(), 'lib/leads/convert-claim.ts'), 'utf8');
    const txStart = core.indexOf('const result = await withTenantDb(');
    expect(txStart).toBeGreaterThan(-1);
    expect(core.indexOf('claimLeadForConversion(tx', txStart)).toBeGreaterThan(txStart);
    expect(core.indexOf('claimLeadForConversion(tx', txStart)).toBeLessThan(core.indexOf('lockQuery', txStart));
    expect(claim).toMatch(/\.from\(leads\)[\s\S]*?\.for\('update'\)/);
  });
});
