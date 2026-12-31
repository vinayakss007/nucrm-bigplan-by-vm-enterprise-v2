/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import Link from 'next/link';
import { FileText, LifeBuoy, Receipt } from 'lucide-react';
import { toDocumentHits, type DocumentHitType } from '@/lib/search/document-hits';
import type { HeaderSearchResults } from './types';

export const DOCUMENT_ICONS: Record<DocumentHitType, React.ComponentType<{ className?: string }>> = {
  ticket: LifeBuoy,
  invoice: Receipt,
  quote: FileText,
};

const GROUPS: { type: DocumentHitType; heading: string; tint: string }[] = [
  { type: 'ticket', heading: 'Tickets', tint: 'text-rose-500' },
  { type: 'invoice', heading: 'Invoices', tint: 'text-emerald-500' },
  { type: 'quote', heading: 'Quotes', tint: 'text-sky-500' },
];

/**
 * The header dropdown's Tickets, Invoices and Quotes groups (flow review
 * finding 8). Same group header and row markup as the other groups in
 * header.tsx; kept here so header.tsx stays under the 500-line limit.
 */
export default function HeaderSearchDocuments({ results, onPick }: {
  results: HeaderSearchResults | null;
  onPick: () => void;
}) {
  if (!results) return null;
  const hits = toDocumentHits(results);
  return (
    <>
      {GROUPS.map(({ type, heading, tint }) => {
        const rows = hits.filter((h) => h.type === type);
        if (rows.length === 0) return null;
        const Icon = DOCUMENT_ICONS[type];
        return (
          <div key={type} data-testid={`search-group-${type}`}>
            <div className="px-4 py-1.5 bg-muted/30 border-b border-border text-[11px] font-bold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><Icon className="w-3 h-3"/>{heading}</div>
            {rows.map((h) => (
              <Link key={h.id} href={h.url} onClick={onPick}
                className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent transition-colors">
                <Icon className={`w-4 h-4 shrink-0 ${tint}`}/>
                <div className="flex-1 min-w-0"><p className="text-sm font-medium truncate">{h.label}</p>{h.detail && <p className="text-xs text-muted-foreground truncate">{h.detail}</p>}</div>
              </Link>
            ))}
          </div>
        );
      })}
    </>
  );
}
