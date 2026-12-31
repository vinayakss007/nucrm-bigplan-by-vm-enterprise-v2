/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Anonymous public tickets waiting for email confirmation (#5446,
 * lib/public-ticket-confirmation.ts): support_tickets.metadata.public_submission
 * .verified is false until the submitter confirms the link mailed to them.
 *
 * Agents see them flagged "Unconfirmed" in the tickets list and can filter on
 * it (GET /api/tenant/tickets?confirmation=unconfirmed|confirmed). The weekly
 * cleanup cron soft-deletes the ones still unconfirmed after
 * TICKET_CONFIRMATION_TTL_DAYS (default 7) days.
 */
import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { PUBLIC_SUBMISSION_KEY } from '@/lib/public-ticket-confirmation';

export const DEFAULT_TICKET_CONFIRMATION_TTL_DAYS = 7;
const MAX_TICKET_CONFIRMATION_TTL_DAYS = 365;

/** TICKET_CONFIRMATION_TTL_DAYS as a whole number of days in 1..365, else the default. */
export function ticketConfirmationTtlDays(raw: string | undefined = process.env['TICKET_CONFIRMATION_TTL_DAYS']): number {
  const trimmed = raw?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) return DEFAULT_TICKET_CONFIRMATION_TTL_DAYS;
  const n = Number(trimmed);
  return n >= 1 && n <= MAX_TICKET_CONFIRMATION_TTL_DAYS ? n : DEFAULT_TICKET_CONFIRMATION_TTL_DAYS;
}

/**
 * True for a ticket filed anonymously and not yet confirmed; staff-created
 * tickets have no public_submission. `metadata` is support_tickets.metadata.
 */
export function unconfirmedTicketSql(metadata: AnyColumn): SQL {
  return sql`coalesce((${metadata} -> ${PUBLIC_SUBMISSION_KEY}::text ->> 'verified') = 'false', false)`;
}

export type TicketConfirmationFilter = 'unconfirmed' | 'confirmed';

export function parseConfirmationFilter(raw: string | null): TicketConfirmationFilter | null {
  return raw === 'unconfirmed' || raw === 'confirmed' ? raw : null;
}

/** The list filter: only unconfirmed tickets, or every other ticket. */
export function confirmationFilterSql(metadata: AnyColumn, filter: TicketConfirmationFilter): SQL {
  return filter === 'unconfirmed' ? unconfirmedTicketSql(metadata) : sql`NOT ${unconfirmedTicketSql(metadata)}`;
}
