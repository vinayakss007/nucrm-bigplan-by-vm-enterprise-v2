/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import Link from 'next/link';
import { Activity, ArrowRight } from 'lucide-react';

/**
 * Settings entry for the AI activity log.
 *
 * This page used to render the "coming soon" placeholder even though the real,
 * fully implemented log lives at /tenant/ai/activity (filters, cost, ratings).
 * Point at the real thing instead of claiming the feature does not exist.
 */
export default function AIActivityLogPage() {
  return (
    <div className="admin-card p-6">
      <h1 className="text-lg font-bold flex items-center gap-2">
        <Activity className="w-5 h-5" /> AI Activity Log
      </h1>
      <p className="text-sm text-muted-foreground mt-1">
        Every AI invocation is recorded in the AI Activity Log with filters, cost and ratings.
      </p>
      <Link
        href="/tenant/ai/activity"
        className="inline-flex items-center gap-1.5 mt-4 text-sm font-semibold text-violet-600 hover:underline"
      >
        Open the AI Activity Log <ArrowRight className="w-4 h-4" />
      </Link>
    </div>
  );
}
