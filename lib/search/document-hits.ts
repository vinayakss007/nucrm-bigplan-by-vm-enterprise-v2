/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import type { HeaderSearchResults } from '@/components/tenant/layout/types';

/**
 * Tickets, invoices and quotes found by GET /api/tenant/search (flow review
 * finding 8). One flat shape for the header dropdown and the ⌘K palette, so
 * both show the same label, detail and link.
 */
export type DocumentHitType = 'ticket' | 'invoice' | 'quote';

export interface DocumentHit {
  type: DocumentHitType;
  id: string;
  /** Invoice/quote number (falling back to the title), or the ticket subject. */
  label: string;
  /** Title when the label is a number, then status and contact name. */
  detail?: string;
  url: string;
}

export const DOCUMENT_TYPE_LABEL: Record<DocumentHitType, string> = {
  ticket: 'Ticket',
  invoice: 'Invoice',
  quote: 'Quote',
};

const PATH: Record<DocumentHitType, string> = {
  ticket: '/tenant/tickets',
  invoice: '/tenant/invoices',
  quote: '/tenant/quotes',
};

export function documentUrl(type: DocumentHitType, id: string): string {
  return `${PATH[type]}/${encodeURIComponent(id)}`;
}

const join = (parts: (string | null | undefined)[], sep: string) =>
  parts.map((p) => p?.trim()).filter(Boolean).join(sep);

function hit(
  type: DocumentHitType,
  row: { id: string; status?: string | null; first_name?: string | null; last_name?: string | null },
  number: string | null | undefined,
  title: string | null | undefined,
): DocumentHit | null {
  const label = number?.trim() || title?.trim();
  if (!row.id || !label) return null;
  const contact = join([row.first_name, row.last_name], ' ');
  const detail = join([number?.trim() ? title : null, row.status, contact], ' · ');
  return { type, id: row.id, label, detail: detail || undefined, url: documentUrl(type, row.id) };
}

/** Tickets, then invoices, then quotes, in the order the API returned them. */
export function toDocumentHits(data: HeaderSearchResults): DocumentHit[] {
  return [
    ...(data.tickets ?? []).map((t) => hit('ticket', t, null, t.subject)),
    ...(data.invoices ?? []).map((i) => hit('invoice', i, i.invoice_number, i.title)),
    ...(data.quotes ?? []).map((q) => hit('quote', q, q.quote_number, q.title)),
  ].filter((h): h is DocumentHit => h !== null);
}
