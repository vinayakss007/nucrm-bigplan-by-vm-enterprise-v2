/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import { useEffect, useMemo, useState } from 'react'
import { Building2, TrendingUp, Users, UserCheck } from 'lucide-react'
import { readRecentRecords, recentRecordsKey, type RecentRecord } from '@/lib/recent-records'
import { RECENT_RECORDS_EVENT } from '@/hooks/use-record-visit'
import { useRecordSearch, type RecordSearchState, type RecordSearchHit } from '@/hooks/use-record-search'
import { DOCUMENT_TYPE_LABEL } from '@/lib/search/document-hits'
import { DOCUMENT_ICONS } from '@/components/tenant/layout/header-search-documents'

/** A record row in the ⌘K palette (search hit or recently viewed). */
export interface PaletteRecordItem {
  id: string
  label: string
  detail: string
  icon: React.ComponentType<{ className?: string }>
  href: string
  category: 'record'
}

const RECORD_ICONS: Record<RecordSearchHit['type'], React.ComponentType<{ className?: string }>> = {
  contact: Users,
  company: Building2,
  deal: TrendingUp,
  lead: UserCheck,
  ...DOCUMENT_ICONS,
}
const RECORD_TYPE_LABEL: Record<RecordSearchHit['type'], string> = {
  contact: 'Contact',
  company: 'Company',
  deal: 'Deal',
  lead: 'Lead',
  ...DOCUMENT_TYPE_LABEL,
}

/**
 * Record rows for the palette: hits from the record search for `search`, and
 * the recently viewed records of this tenant and user. Recents are read on
 * open (expired entries are evicted on read) and refreshed when a detail
 * page records a visit or another tab writes the key.
 */
export function usePaletteRecords(open: boolean, search: string, tenantId?: string, userId?: string): {
  recordSearch: RecordSearchState
  recordHitItems: PaletteRecordItem[]
  recentRecordItems: PaletteRecordItem[]
} {
  const recordsKey = recentRecordsKey(tenantId, userId)
  const [recentRecords, setRecentRecords] = useState<RecentRecord[]>([])
  const recordSearch = useRecordSearch(open ? search : '')

  useEffect(() => {
    if (!open || !recordsKey) { setRecentRecords([]); return }
    const load = () => setRecentRecords(readRecentRecords(window.localStorage, recordsKey))
    load()
    const onStorage = (e: StorageEvent) => { if (e.key === recordsKey) load() }
    window.addEventListener(RECENT_RECORDS_EVENT, load)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(RECENT_RECORDS_EVENT, load)
      window.removeEventListener('storage', onStorage)
    }
  }, [open, recordsKey])

  const recordHitItems = useMemo((): PaletteRecordItem[] => {
    if (recordSearch.status !== 'ok') return []
    return recordSearch.hits.map(h => ({
      id: `record:${h.type}:${h.id}`,
      label: h.label,
      detail: h.detail ? `${RECORD_TYPE_LABEL[h.type]} · ${h.detail}` : RECORD_TYPE_LABEL[h.type],
      icon: RECORD_ICONS[h.type],
      href: h.url,
      category: 'record' as const,
    }))
  }, [recordSearch])

  const recentRecordItems = useMemo((): PaletteRecordItem[] => recentRecords.map(r => ({
    id: `recent-record:${r.type}:${r.id}`,
    label: r.label,
    detail: RECORD_TYPE_LABEL[r.type],
    icon: RECORD_ICONS[r.type],
    href: r.url,
    category: 'record' as const,
  })), [recentRecords])

  return { recordSearch, recordHitItems, recentRecordItems }
}
