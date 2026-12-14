import { describe, it, expect, vi } from 'vitest';

vi.mock('@/drizzle/db', () => ({ db: {} }));
vi.mock('@/drizzle/schema', () => ({ tenants: {} }));
vi.mock('@/drizzle/schema/lead-warming', () => ({ leadWarmingCampaigns: {} }));

import { resolveReplyOwner } from '@/lib/lead-warming/owner';

describe('resolveReplyOwner (buy signal must not depend on assignment)', () => {
  it('prefers the contact assignee', () => {
    expect(resolveReplyOwner('u-assignee', 'u-creator', 'u-owner')).toBe('u-assignee');
  });

  it('falls back to the campaign creator', () => {
    expect(resolveReplyOwner(null, 'u-creator', 'u-owner')).toBe('u-creator');
  });

  it('falls back to the workspace owner', () => {
    expect(resolveReplyOwner(undefined, undefined, 'u-owner')).toBe('u-owner');
  });

  it('returns null only when no owner exists anywhere', () => {
    expect(resolveReplyOwner(null, null, null)).toBeNull();
  });
});
