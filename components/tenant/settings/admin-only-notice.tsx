/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { ShieldX } from 'lucide-react';

/** Shown instead of an admin-only settings page to a member who opened its URL. */
export function AdminOnlyNotice({ what }: { what: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" aria-hidden="true" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only workspace admins can view {what}.</p>
    </div>
  );
}
