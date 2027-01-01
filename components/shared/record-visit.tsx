/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useRecordVisit } from '@/hooks/use-record-visit';
import type { RecentRecordType } from '@/lib/recent-records';

/** {@link useRecordVisit} for server-rendered detail pages. Renders nothing. */
export default function RecordVisit({ type, id, label }: { type: RecentRecordType; id: string; label: string | null | undefined }) {
  useRecordVisit(type, id, label);
  return null;
}
