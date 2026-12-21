/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The anonymous booking-link lookup context (#4628).
 *
 * A public booking page knows only its slug. Resolving that slug to a workspace
 * is itself a read of `booking_links`, whose tenant policy compares `tenant_id`
 * to `app.current_tenant` — a value the request does not have yet, because
 * finding it is the point of the query. Under the fail-closed deparse that is a
 * silent zero-row read, so the link would 404 while it is live.
 *
 * Same shape as #2446's `lib/db/portal-lookup-context.ts` and #3163's
 * `lib/db/form-capture-context.ts`: one GUC naming the single row the caller may
 * read, a SELECT-only policy behind it (migration 0157), the value
 * transaction-local inside this scope, and the GUC listed in the reset on every
 * pooled checkout (`lib/db/pool.ts`, `lib/db/request-connection.ts`).
 *
 * The tenant-scoped work that FOLLOWS still runs in `withTenantContext()`: this
 * context is SELECT-only and knows no tenant.
 */

import { db } from '@/drizzle/db';
import { sql } from 'drizzle-orm';
import { hasTransaction, isMockClient, type RlsTransaction } from '@/lib/db/rls';
import { BOOKING_SLUG_RE } from '@/lib/booking/slug';

/** The GUC migration 0157's public lookup arm keys off. */
export const BOOKING_LOOKUP_SLUG_GUC = 'app.booking_lookup_slug';

/**
 * A booking slug is the public URL segment: lowercase letters, digits and
 * dashes, 2–64 chars. The policy compares text, so the format is not a cast
 * safety issue like `app.form_lookup_id` is; it is bounded anyway so a request
 * cannot make the policy compare a 1 MB string against every row.
 */

/** Normalise and validate a slug before it reaches the policy, or throw. */
export function bookingLookupValue(slug: string): string {
  const value = (slug ?? '').trim().toLowerCase();
  if (!value) {
    throw new Error('[RLS] booking lookup called with an empty slug — refusing to open a public read on nothing');
  }
  if (!BOOKING_SLUG_RE.test(value)) {
    throw new Error('[RLS] booking lookup slug is not a valid booking slug');
  }
  return value;
}

function bookingLookupStatement(value: string, isLocal: ReturnType<typeof sql>): ReturnType<typeof sql> {
  return sql`SELECT set_config(${BOOKING_LOOKUP_SLUG_GUC}, ${value}, ${isLocal})`;
}

/**
 * Mark the transaction (or, with no `tx`, the current checkout) as resolving one
 * public booking link by slug.
 */
export async function setBookingLookupContext(slug: string, tx?: RlsTransaction): Promise<void> {
  const value = bookingLookupValue(slug);
  const client = tx || db;
  if (isMockClient(client)) return;
  const isLocal = tx ? sql`true` : sql`false`;
  await client.execute(bookingLookupStatement(value, isLocal));
}

/**
 * Read one active booking link on behalf of an anonymous caller.
 *
 * Keep `fn` to the lookup itself, the way `withPortalLookupContext` says: the
 * policy already restricts it to the one active, live row the slug names, and
 * everything tenant-scoped that follows goes through
 * `withTenantContext(link.tenantId, NO_USER_SENTINEL, …)`.
 */
export async function withBookingLookupContext<T>(
  slug: string,
  fn: (tx: RlsTransaction) => Promise<T>,
): Promise<T> {
  const value = bookingLookupValue(slug);
  if (!hasTransaction(db)) return fn(db as unknown as Parameters<typeof fn>[0]);
  return await db.transaction(async (tx) => {
    await tx.execute(bookingLookupStatement(value, sql`true`));
    return fn(tx);
  });
}
