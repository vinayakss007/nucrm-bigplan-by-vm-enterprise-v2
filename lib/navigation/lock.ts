/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Why a navigation entry is locked (#4619).
 *
 * The sidebar used to drop an item entirely when a module was off or a
 * permission was missing, so the feature looked like it did not exist. The
 * reason is computed here as a pure function so the ordering (module, then
 * admin-only, then permission) is testable without rendering the sidebar.
 */

export type NavLockReason = 'module' | 'permission' | 'admin';

export interface NavLockItem {
  module?: string;
  perm?: string;
  adminOnly?: boolean;
}

export interface NavLockState {
  hasModule: (moduleId: string) => boolean;
  isAdmin: boolean;
  permissions?: Record<string, boolean> | null;
}

/** The first reason this item cannot be used, or null when it is fully available. */
export function navLockReason(item: NavLockItem, state: NavLockState): NavLockReason | null {
  if (item.module && !state.hasModule(item.module)) return 'module';
  if (item.adminOnly && !state.isAdmin) return 'admin';
  if (item.perm && !(state.isAdmin || state.permissions?.['all'] || state.permissions?.[item.perm])) return 'permission';
  return null;
}

/** Human explanation shown as the item's title / aria description. */
export const NAV_LOCK_TEXT: Record<NavLockReason, string> = {
  module: 'Module off — open Modules to enable it',
  admin: 'Admin only',
  permission: 'No access — ask your admin',
};
