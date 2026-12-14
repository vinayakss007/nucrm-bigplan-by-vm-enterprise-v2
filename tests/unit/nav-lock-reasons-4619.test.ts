/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { navLockReason, NAV_LOCK_TEXT } from '@/lib/navigation/lock';

const open = {
  hasModule: () => true,
  isAdmin: true,
  permissions: { 'reports.view': true },
};

describe('navLockReason (#4619)', () => {
  it('is unlocked when every gate is satisfied', () => {
    expect(navLockReason({ module: 'forms-builder', perm: 'reports.view' }, open)).toBeNull();
    expect(navLockReason({}, open)).toBeNull();
  });

  it('reports a module that is off, even when a permission is also missing', () => {
    expect(navLockReason(
      { module: 'forms-builder', perm: 'reports.view' },
      { ...open, hasModule: () => false },
    )).toBe('module');
  });

  it('reports an admin-only item for a non-admin', () => {
    expect(navLockReason(
      { adminOnly: true },
      { ...open, isAdmin: false },
    )).toBe('admin');
  });

  it('reports a missing permission, with isAdmin and the wildcard both granting it', () => {
    const item = { perm: 'reports.view' };
    expect(navLockReason(item, { ...open, isAdmin: false, permissions: {} })).toBe('permission');
    expect(navLockReason(item, { ...open, isAdmin: false, permissions: { all: true } })).toBeNull();
    expect(navLockReason(item, { ...open, isAdmin: true, permissions: {} })).toBeNull();
  });

  it('has a plain-language explanation for every reason', () => {
    expect(NAV_LOCK_TEXT.module).toMatch(/Modules/);
    expect(NAV_LOCK_TEXT.admin).toMatch(/Admin/);
    expect(NAV_LOCK_TEXT.permission).toMatch(/admin/);
  });
});
