/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The public booking slug contract (#4628).
 *
 * Kept in its own dependency-free module because three different worlds need
 * it: the RLS lookup context (server), the Zod request schemas, and the public
 * page (client). Pulling it from `lib/booking/service.ts` would drag the
 * database client into the browser bundle.
 *
 * Format: lowercase letters, digits and dashes, at most 64 chars, no leading or
 * trailing dash. It is a URL path segment, so anything else is rejected before
 * it can reach a query.
 */
export const BOOKING_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function normalizeBookingSlug(slug: string | null | undefined): string | null {
  const value = (slug ?? '').trim().toLowerCase();
  return BOOKING_SLUG_RE.test(value) ? value : null;
}
