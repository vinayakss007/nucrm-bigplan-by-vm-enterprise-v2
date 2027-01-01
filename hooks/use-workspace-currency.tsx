'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { DEFAULT_CURRENCY, normalizeCurrencyCode } from '@/lib/currency';

/**
 * The workspace currency (tenants.settings.default_currency), for formatting
 * CRM amounts: deals, pipeline totals, forecasts. app/tenant/layout.tsx reads
 * it on the server and mounts the provider, so the server HTML and the first
 * client render already agree (no USD flash, no hydration difference). Outside
 * the tenant shell (portal, superadmin, tests) it is USD.
 */
const WorkspaceCurrencyContext = createContext<string>(DEFAULT_CURRENCY);

export function WorkspaceCurrencyProvider({ currency, children }: { currency: string; children: ReactNode }) {
  return (
    <WorkspaceCurrencyContext.Provider value={normalizeCurrencyCode(currency) ?? DEFAULT_CURRENCY}>
      {children}
    </WorkspaceCurrencyContext.Provider>
  );
}

export function useWorkspaceCurrency(): string {
  return useContext(WorkspaceCurrencyContext);
}
