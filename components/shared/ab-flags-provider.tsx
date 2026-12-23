/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { createContext, useContext } from 'react';

/**
 * A/B UI harness (#4994).
 *
 * A is the current UI and is what every component renders unless a flag says
 * otherwise. The tenant layout resolves the `AB_UI_FLAG_KEYS` server-side (per
 * tenant/user override or rollout percentage) and hands only those booleans
 * down, so no flag configuration leaks into the client.
 */
export type AbFlagValues = Readonly<Record<string, boolean>>;

const AbFlagsContext = createContext<AbFlagValues>({});

export function AbFlagsProvider({ flags, children }: { flags: AbFlagValues; children: React.ReactNode }) {
  return <AbFlagsContext.Provider value={flags}>{children}</AbFlagsContext.Provider>;
}

/**
 * True only when the flag is exactly `true`: a missing key, a false value or a
 * malformed payload all render the current UI, never an untested variant.
 */
export function useAbFlag(key: string): boolean {
  return useContext(AbFlagsContext)[key] === true;
}
