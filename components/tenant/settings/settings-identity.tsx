/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { createContext, useContext, type ReactNode } from 'react';
import { useApiQuery } from '@/lib/query/client';

interface SettingsIdentity {
  isAdmin: boolean;
  failed: boolean;
  /** False until /api/tenant/me has answered (data or error), so a page can avoid flashing a read-only state at an admin. */
  ready: boolean;
  /**
   * Same rule as `can()` in lib/auth/middleware.ts: admins pass, `all` passes, otherwise
   * the named permission must be granted. The server still decides; this only decides
   * what to show (#5021).
   */
  can: (permission: string) => boolean;
}

const SettingsIdentityContext = createContext<SettingsIdentity>({
  isAdmin: false,
  failed: false,
  ready: false,
  can: () => false,
});

/**
 * One `/api/tenant/me` read for the settings shell. Nested pages use the same
 * TanStack query key, so they share this result instead of issuing their own
 * request. #4114: the nav and mobile picker used to each fetch identity again.
 */
export function SettingsIdentityProvider({ children }: { children: ReactNode }) {
  const { data, error } = useApiQuery<{ is_admin?: boolean; is_super_admin?: boolean; permissions?: Record<string, boolean> }>(
    ['tenant', 'me'],
    '/api/tenant/me',
    { retry: false },
  );
  // #5364: useApiQuery answers as the server rendered while hydrating, so a /me
  // already in the browser cache cannot make the first client render differ.
  const known = data;
  const knownError = error;
  const isAdmin = known?.is_admin ?? false;
  const permissions = known?.permissions ?? {};
  const isSuperAdmin = known?.is_super_admin ?? false;
  const value: SettingsIdentity = {
    isAdmin,
    failed: Boolean(knownError) && !known,
    ready: Boolean(known) || Boolean(knownError),
    can: (permission) => isAdmin || isSuperAdmin || permissions['all'] === true || permissions[permission] === true,
  };
  return <SettingsIdentityContext.Provider value={value}>{children}</SettingsIdentityContext.Provider>;
}

export function useSettingsIdentity(): SettingsIdentity {
  return useContext(SettingsIdentityContext);
}

/**
 * Whether to show a write control that needs `permission` (#5021). True until
 * /me has answered, so an admin never sees the control flash away and back.
 */
export function useSettingsPermission(permission: string): boolean {
  const { can, ready } = useSettingsIdentity();
  return !ready || can(permission);
}
