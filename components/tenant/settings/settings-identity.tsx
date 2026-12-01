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
}

const SettingsIdentityContext = createContext<SettingsIdentity>({ isAdmin: false, failed: false });

/**
 * One `/api/tenant/me` read for the settings shell. Nested pages use the same
 * TanStack query key, so they share this result instead of issuing their own
 * request. #4114: the nav and mobile picker used to each fetch identity again.
 */
export function SettingsIdentityProvider({ children }: { children: ReactNode }) {
  const { data, error } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
    { retry: false },
  );
  const value: SettingsIdentity = {
    isAdmin: data?.is_admin ?? false,
    failed: Boolean(error) && !data,
  };
  return <SettingsIdentityContext.Provider value={value}>{children}</SettingsIdentityContext.Provider>;
}

export function useSettingsIdentity(): SettingsIdentity {
  return useContext(SettingsIdentityContext);
}
