/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, deals, activities, leads, tasks, tenants, contactTags, followUps, recordLinks, contactScores, contactMergeHistory } from '@/drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { contactMergeBodySchema } from '@/lib/api/schemas/api-b-1';
import { ownerScope } from '@/lib/api/owner-scope';
import { cancelOpenEnrollments } from '@/lib/cron/sequence-steps';
import { withApiRoute } from '@/lib/api/with-api-route';
import { relinkContactReferences } from './relink';

/**
 * POST /api/tenant/contacts/merge
 * Merge two duplicate contacts into one.
 *
 * Body: { primary_id: string, duplicate_id: string }
 *
 * Every record that references the duplicate (deals, activities, tasks, leads,
 * invoices, quotes, tickets, emails, WhatsApp, … — see ./relink.ts) is
 * reassigned to the primary contact. Tags, custom fields, follow-ups, and
 * conversion links are merged/preserved. The duplicate is then soft-deleted.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'contacts-merge', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contacts.merge');
    if (deny) return deny;

    const parsed = validateBody(contactMergeBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { primary_id, duplicate_id } = parsed.data;

    if (primary_id === duplicate_id) {
      return NextResponse.json({ error: 'Cannot merge a contact with itself' }, { status: 400 });
    }

    // Verify both contacts exist and belong to tenant
    // #2701 — `contacts.edit` alone is not enough here: this write soft-deletes
    // one row and re-points another rep's deals, tasks, leads and follow-ups
    // onto a different one. Merge answers with the same 404 the record path
    // uses, so a foreign id reads as absent rather than as forbidden.
    const mergeScope = ownerScope(ctx, 'contacts.view_all', contacts);

    const [primary] = await db
      .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, tags: contacts.tags, customFields: contacts.customFields })
      .from(contacts)
      .where(and(eq(contacts.id, primary_id), eq(contacts.tenantId, ctx.tenantId), sql`${contacts.deletedAt} IS NULL`, mergeScope))
      .limit(1);

    const [duplicate] = await db
      .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, tags: contacts.tags, customFields: contacts.customFields })
      .from(contacts)
      .where(and(eq(contacts.id, duplicate_id), eq(contacts.tenantId, ctx.tenantId), sql`${contacts.deletedAt} IS NULL`, mergeScope))
      .limit(1);

    if (!primary) return NextResponse.json({ error: 'Primary contact not found' }, { status: 404 });
    if (!duplicate) return NextResponse.json({ error: 'Duplicate contact not found' }, { status: 404 });

    // Merge in a transaction
    const { cancelledEnrollments } = await db.transaction(async (tx) => {
      // ── 1. Merge tags (combine array + reassign junction rows) ──
      const primaryTags = (primary.tags ?? []) as string[];
      const duplicateTags = (duplicate.tags ?? []) as string[];
      const mergedTags = [...new Set([...primaryTags, ...duplicateTags])];

      await tx.update(contacts)
        .set({ tags: mergedTags })
        // The pre-read is what made these tenant-safe; a write whose tenant
        // scope lives only in a different statement is one refactor away from a
        // cross-tenant mutation (#2701, same shape as #2698's enrich).
        .where(and(eq(contacts.id, primary_id), eq(contacts.tenantId, ctx.tenantId)));

      // Reassign contactTags junction rows (INSERT ON CONFLICT for idempotency)
      const dupContactTags = await tx
        .select({ tagId: contactTags.tagId })
        .from(contactTags)
        .where(eq(contactTags.contactId, duplicate_id));

      if (dupContactTags.length > 0) {
        const insertValues = dupContactTags.map(row => ({
          contactId: primary_id,
          tagId: row.tagId,
        }));
        await tx.insert(contactTags)
          .values(insertValues)
          .onConflictDoNothing();
      }

      // Delete duplicate's contactTags
      await tx.delete(contactTags)
        .where(eq(contactTags.contactId, duplicate_id));

      // ── 2. Merge custom fields (deep merge, primary wins on conflict) ──
      const primaryCF = (primary.customFields ?? {}) as Record<string, unknown>;
      const duplicateCF = (duplicate.customFields ?? {}) as Record<string, unknown>;
      const mergedCF = { ...duplicateCF, ...primaryCF };

      await tx.update(contacts)
        .set({ customFields: mergedCF })
        .where(and(eq(contacts.id, primary_id), eq(contacts.tenantId, ctx.tenantId)));

      // ── 3. Reassign deals ──
      await tx.update(deals)
        .set({ contactId: primary_id })
        .where(and(eq(deals.contactId, duplicate_id), eq(deals.tenantId, ctx.tenantId)));

      // ── 4. Reassign activities ──
      await tx.update(activities)
        .set({ contactId: primary_id })
        .where(and(eq(activities.contactId, duplicate_id), eq(activities.tenantId, ctx.tenantId)));

      // ── 5. Reassign tasks ──
      await tx.update(tasks)
        .set({ contactId: primary_id })
        .where(and(eq(tasks.contactId, duplicate_id), eq(tasks.tenantId, ctx.tenantId)));

      // ── 6. Reassign leads ──
      await tx.update(leads)
        .set({ contactId: primary_id })
        .where(and(eq(leads.contactId, duplicate_id), eq(leads.tenantId, ctx.tenantId)));

      // ── 7. Update leads.convertedContactId (conversion links) ──
      await tx.update(leads)
        .set({ convertedContactId: primary_id })
        .where(and(eq(leads.convertedContactId, duplicate_id), eq(leads.tenantId, ctx.tenantId)));

      // ── 8. Reassign follow-ups ──
      await tx.update(followUps)
        .set({ contactId: primary_id })
        .where(and(eq(followUps.contactId, duplicate_id), eq(followUps.tenantId, ctx.tenantId)));

      // ── 9. Reassign record links (conversion/related links) ──
      await tx.update(recordLinks)
        .set({ fromId: primary_id })
        .where(and(
          eq(recordLinks.fromType, 'contact'),
          eq(recordLinks.fromId, duplicate_id),
          eq(recordLinks.tenantId, ctx.tenantId),
        ));

      await tx.update(recordLinks)
        .set({ toId: primary_id })
        .where(and(
          isNull(recordLinks.deletedAt),
          eq(recordLinks.toType, 'contact'),
          eq(recordLinks.toId, duplicate_id),
          eq(recordLinks.tenantId, ctx.tenantId),
        ));

      // ── 10. Reassign contact scores ──
      // One score per contact (unique index): when the primary already has one,
      // the duplicate's is derived data and is dropped rather than moved, or the
      // move below fails the whole merge.
      await tx.delete(contactScores)
        .where(and(
          eq(contactScores.contactId, duplicate_id),
          eq(contactScores.tenantId, ctx.tenantId),
          sql`EXISTS (SELECT 1 FROM ${contactScores} AS keep WHERE keep.contact_id = ${primary_id})`,
        ));
      await tx.update(contactScores)
        .set({ contactId: primary_id })
        .where(and(eq(contactScores.contactId, duplicate_id), eq(contactScores.tenantId, ctx.tenantId)));

      // ── 10b. Everything else that references the duplicate (#finder2-2):
      // invoices, quotes, tickets, contracts, emails, calls, WhatsApp, files…
      // Left behind, the purge would later NULL or cascade-delete them.
      await relinkContactReferences(tx, ctx.tenantId, duplicate_id, primary_id);

      // ── 11. Record merge history ──
      const mergedFields: Record<string, { primary: unknown; duplicate: unknown }> = {};
      if (primaryTags.length === 0 && duplicateTags.length > 0) {
        mergedFields.tags = { primary: primaryTags, duplicate: duplicateTags };
      }
      if (Object.keys(primaryCF).length === 0 && Object.keys(duplicateCF).length > 0) {
        mergedFields.customFields = { primary: primaryCF, duplicate: duplicateCF };
      }

      await tx.insert(contactMergeHistory).values({
        tenantId: ctx.tenantId,
        primaryContactId: primary_id,
        mergedContactId: duplicate_id,
        mergedBy: ctx.userId,
        mergedFields,
        reason: 'Contact merge',
      });

      // ── 12. Soft-delete the duplicate ──
      await tx.update(contacts)
        .set({
          deletedAt: new Date(),
          deletedBy: ctx.userId,
          metadata: sql`jsonb_set(COALESCE(${contacts.metadata}, '{}'), '{merged_into}', ${JSON.stringify(primary_id)}::jsonb)`,
        })
        .where(and(eq(contacts.id, duplicate_id), eq(contacts.tenantId, ctx.tenantId)));

      // #2392: the duplicate is gone, so its drip has no subject. Every other
      // record of its was reassigned to the primary above; `sequence_enrollments`
      // is deliberately NOT, because re-enrolling the merged-away address into
      // the primary's sequences would send mail nobody asked for. Cancel them
      // in this transaction instead.
      const cancelledEnrollments = await cancelOpenEnrollments(tx, ctx.tenantId, {
        contactId: duplicate_id,
      });

      // Decrement contact counter (duplicate is effectively removed)
      await tx.update(tenants)
        .set({ currentContacts: sql`greatest(0, ${tenants.currentContacts} - 1)` })
        .where(eq(tenants.id, ctx.tenantId));

      // Log the merge as an activity
      await tx.insert(activities).values({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        entityType: 'contact',
        entityId: primary_id,
        contactId: primary_id,
        eventType: 'contact_update',
        action: 'merge',
        description: `Merged duplicate contact "${duplicate.firstName} ${duplicate.lastName}" into this record`,
      });

      return { cancelledEnrollments };
    });

    return NextResponse.json({
      data: {
        primary_id,
        duplicate_id,
        merged: true,
        cancelledEnrollments,
        message: `Successfully merged "${duplicate.firstName} ${duplicate.lastName}" into "${primary.firstName} ${primary.lastName}"`,
      },
    });
  } catch (err) {
    return apiError(err);
  }
});
