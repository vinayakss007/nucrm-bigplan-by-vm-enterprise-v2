/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { KeyRound } from 'lucide-react';

/**
 * Link into the OAuth2 authorization-code connect flow for a saved plugin.
 * Kept out of the plugins page so that page stays under its line ratchet.
 */
export function OAuthConnect({ pluginId }: { pluginId: string }) {
  return (
    <a
      href={`/api/tenant/plugin-engine/oauth/authorize?pluginId=${encodeURIComponent(pluginId)}`}
      className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent"
    >
      <KeyRound className="w-3 h-3" />Connect OAuth
    </a>
  );
}
