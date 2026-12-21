/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invalidateTenantCache = vi.fn(async (_tenantId: string) => undefined);

vi.mock('@/lib/cache', () => ({
  invalidateTenantCache: (tenantId: string) => invalidateTenantCache(tenantId),
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe('tenant cleanup result', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('purges the cache but never claims external resources were cleaned', async () => {
    const { processTenantCleanup } = await import('@/lib/tenant-cleanup');

    const result = await processTenantCleanup('tenant-1');

    expect(invalidateTenantCache).toHaveBeenCalledWith('tenant-1');
    // The worker used to hardcode this to true while the job only logged.
    expect(result.cleaned).toBe(false);
    expect(result.done).toContain('redis cache keys');
    expect(result.needsManual).toEqual(expect.arrayContaining([
      expect.stringContaining('Stripe'),
      expect.stringContaining('S3'),
      expect.stringContaining('OAuth'),
    ]));
  });
});
