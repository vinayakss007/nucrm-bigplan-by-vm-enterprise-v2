/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isEntityId } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';
import {
  buildHeuristicSuggestions,
  fetchClearbitEnrichment,
  getClearbitKey,
  type EnrichmentFields,
} from '@/lib/integrations/enrichment';
import { logError } from '@/lib/errors-server';

/**
 * POST /api/tenant/contacts/:id/enrich
 * Enrich a contact with additional data from external sources.
 *
 * Currently uses a simple heuristic enrichment:
 * - Generates LinkedIn URL from name + company
 * - Estimates company domain from email
 * - Adds timezone guess from phone country code
 *
 * Future: integrate with Clearbit, Apollo, ZoomInfo APIs.
 */
export const POST = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const limited = await rateLimitMutating(request, 'contact-enrich', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const { id } = await params;
    if (!isEntityId(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // Fetch contact
    const [contact] = await db
      .select({
        id: contacts.id,
        assignedTo: contacts.assignedTo,
        createdBy: contacts.createdBy,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        phone: contacts.phone,
        jobTitle: contacts.jobTitle,
        metadata: contacts.metadata,
      })
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.tenantId, ctx.tenantId), sql`${contacts.deletedAt} IS NULL`))
      .limit(1);

    if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });

    // #2698 — enrich writes contacts.metadata, and this route was reachable by
    // the callers contacts/[id]:195-200 refuses: sales_rep holds contacts.edit
    // (definitions.ts:133) and not contacts.view_all.
    if (!can(ctx, 'contacts.view_all')) {
      if (contact.assignedTo !== ctx.userId && contact.createdBy !== ctx.userId) {
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 });
      }
    }

    // A provider lookup when the deployment configured one; deterministic
    // hints either way. Only provider fields are treated as facts (#4770).
    const suggestions = buildHeuristicSuggestions(contact);

    const clearbitKey = getClearbitKey();
    let fields: EnrichmentFields | null = null;
    if (clearbitKey) {
      try {
        fields = await fetchClearbitEnrichment(clearbitKey, contact);
      } catch (err) {
        await logError({ error: err, context: 'contacts/[id]/enrich provider' });
      }
    }

    const enrichment = {
      source: fields ? 'clearbit' : 'heuristic',
      applied: Boolean(fields),
      fields,
      suggestions,
      enriched_at: new Date().toISOString(),
    };

    // Merge into metadata
    const existingMeta = (contact.metadata as Record<string, unknown>) || {};
    const newMeta = { ...existingMeta, enrichment };

    await db
      .update(contacts)
      .set({ metadata: newMeta, updatedAt: new Date() })
      // The pre-read above is what made this tenant-safe; a write whose tenant
      // scope lives in a different statement than the write is one refactor
      // away from a cross-tenant mutation (#2698).
      .where(and(eq(contacts.id, id), eq(contacts.tenantId, ctx.tenantId)));

    return NextResponse.json({
      data: { contact_id: id, ...enrichment },
    });
  } catch (err) {
    return apiError(err);
  }
});
