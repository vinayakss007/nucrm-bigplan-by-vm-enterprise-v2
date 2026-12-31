/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { createContext, useContext, useEffect } from 'react';
import { clientLogWarn } from '@/lib/client-logger';
import { recentRecordsKey, saveRecentRecord, type RecentRecordType } from '@/lib/recent-records';

/** Tenant and user the recent-records list belongs to. Provided by the tenant shell. */
export interface RecentRecordsScopeValue {
  tenantId: string;
  userId: string;
}

export const RecentRecordsScope = createContext<RecentRecordsScopeValue | null>(null);

/** Window event fired after a visit is stored, so an open palette can refresh. */
export const RECENT_RECORDS_EVENT = 'nucrm:recent-records';

/**
 * Record that the user opened a record's detail page, for the ⌘K "Recent"
 * group. Call once at the top of a contact, company, deal or lead detail page.
 * Stores only type, id, label and URL (see lib/recent-records.ts). Does
 * nothing outside the tenant shell or without a label.
 */
export function useRecordVisit(type: RecentRecordType, id: string | null | undefined, label: string | null | undefined): void {
  const scope = useContext(RecentRecordsScope);
  const key = recentRecordsKey(scope?.tenantId, scope?.userId);
  useEffect(() => {
    if (!key || !id || !label?.trim()) return;
    try {
      if (saveRecentRecord(window.localStorage, key, { type, id, label })) {
        window.dispatchEvent(new CustomEvent(RECENT_RECORDS_EVENT));
      }
    } catch (e) {
      clientLogWarn('recent-records:write', 'recent record could not be stored', e);
    }
  }, [key, type, id, label]);
}
