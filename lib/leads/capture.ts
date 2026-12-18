/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One lead-capture adapter for every entry path (#4623).
 *
 * Before this module each door wrote its own thing: form submit upserted a
 * contact only, public lead capture inserted a lead with no contact, the chat
 * widget inserted a CONTACT and stored it in `chat_sessions.converted_lead_id`,
 * and inbound webhooks wrote whichever entity the payload named. The same
 * person arriving twice through two doors became two records with different
 * sources, no owner and no shared history.
 *
 * `captureLead` is the single server-side funnel:
 *   - dedupe by lower(email) against non-deleted leads, serialized per
 *     (tenant, email) with a transaction-scoped advisory lock;
 *   - resolve-or-create the contact through lib/contacts/resolve.ts (which
 *     owns the `tenants.current_contacts` bump);
 *   - create the lead with a per-tenant OID, `source`, `contact_id`, and then
 *     run the tenant's assignment rules;
 *   - write the lead activity and the unified contact-timeline row exactly
 *     once per new lead.
 *
 * It must run inside a tenant-scoped transaction: every caller already has
 * one (withTenantContext for public paths / webhooks, the caller's tx for the
 * authenticated lead door). This module deliberately does not open a context
 * of its own, and never derives a tenant from unauthenticated input.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { activities, leadActivities, leads } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';
import { resolveOrCreateCompany, resolveOrCreateContactForLead } from '@/lib/contacts/resolve';
import { resolveAssignee } from '@/lib/assignment-resolver';
import { generateLeadOid } from '@/lib/leads/oid';

export interface CaptureLeadInput {
  tenantId: string;
  /** Lead source label, e.g. `Form: Contact us`, `live_chat`, `api`. */
  source: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  title?: string | null;
  companyName?: string | null;
  companyId?: string | null;
  message?: string | null;
  tags?: string[] | null;
  formId?: string | null;
  /**
   * Authenticated actor. Omitted by public paths (forms, embed, chat widget):
   * it is written to users-FK columns only when it names a real user.
   */
  actorId?: string | null;
  /** Caller-named assignee. When present the assignment rules do not run. */
  assignedTo?: string | null;
  /** Default owner when no rule (and no explicit assignee) decides. */
  fallbackAssignee?: string | null;
  /** Reactivate a lost/unqualified lead when the same person comes back. */
  reactivate?: boolean;
  /** Arbitrary provenance stored on the lead activity row. */
  payload?: Record<string, unknown>;
  /** Columns the calling door owns (custom fields, lifecycle stage, ...). */
  extraLeadFields?: Partial<typeof leads.$inferInsert>;
}

export interface CaptureLeadResult {
  leadId: string;
  contactId: string | null;
  created: boolean;
  assignedTo: string | null;
}

function normalizeEmail(email: string | null | undefined): string | null {
  const value = email?.trim().toLowerCase();
  return value ? value : null;
}

function mergeTags(current: string[] | null | undefined, incoming: string[] | null | undefined): string[] {
  return Array.from(new Set([...(current ?? []), ...(incoming ?? [])].filter(Boolean)));
}

/**
 * Capture a lead. Caller owns the transaction and its tenant context.
 */
export async function captureLead(
  tx: RlsTransaction,
  input: CaptureLeadInput
): Promise<CaptureLeadResult> {
  const { tenantId, source } = input;
  const email = normalizeEmail(input.email);
  const actorId = input.actorId || null;

  // Company resolution deliberately runs BEFORE the per-person lock: holding
  // that lock across an unrelated lookup+insert would serialize every
  // submission for the company's sake (#2530). It is still inside the
  // caller's transaction, so a failed capture cannot strand a company row.
  const companyId =
    input.companyId ??
    (await resolveOrCreateCompany(tx, tenantId, actorId, {
      companyName: input.companyName,
    }));

  // Serialize concurrent captures for the same person, so the dedupe read and
  // the insert below cannot both miss (there is no unique index on email).
  if (email) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId} || ':' || ${email}, 0))`
    );
  }

  const existing = email
    ? await tx.query.leads.findFirst({
        where: and(
          eq(leads.tenantId, tenantId),
          eq(sql`lower(${leads.email})`, email),
          isNull(leads.deletedAt)
        ),
        columns: {
          id: true,
          contactId: true,
          tags: true,
          leadStatus: true,
          assignedTo: true,
        },
      })
    : null;

  if (existing) {
    let contactId = existing.contactId ?? null;
    if (!contactId && email) {
      const resolved = await resolveOrCreateContactForLead(tx, tenantId, actorId, {
        firstName: input.firstName,
        lastName: input.lastName,
        email,
        phone: input.phone,
        title: input.title,
        companyName: input.companyName,
        companyId,
        source,
        tags: input.tags,
        assignedTo: input.assignedTo ?? input.fallbackAssignee ?? null,
      });
      contactId = resolved.contactId;
    }

    const newTags = mergeTags(existing.tags as string[] | null, input.tags);
    await tx
      .update(leads)
      .set({
        contactId: existing.contactId ? undefined : contactId ?? undefined,
        phone: input.phone?.trim() || undefined,
        companyName: input.companyName?.trim() || undefined,
        companyId: companyId || undefined,
        tags: newTags.length > 0 ? newTags : undefined,
        leadStatus:
          input.reactivate && ['lost', 'unqualified'].includes(existing.leadStatus ?? '')
            ? 'new'
            : undefined,
        formSubmissionsCount: input.formId
          ? sql`COALESCE(${leads.formSubmissionsCount}, 0) + 1`
          : undefined,
        lastActivityAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(leads.id, existing.id), eq(leads.tenantId, tenantId)));

    return {
      leadId: existing.id,
      contactId,
      created: false,
      assignedTo: existing.assignedTo ?? null,
    };
  }

  const resolved = await resolveOrCreateContactForLead(tx, tenantId, actorId, {
    firstName: input.firstName,
    lastName: input.lastName,
    email,
    phone: input.phone,
    title: input.title,
    companyName: input.companyName,
    companyId,
    source,
    tags: input.tags,
    assignedTo: input.assignedTo ?? input.fallbackAssignee ?? null,
  });

  const leadOid = await generateLeadOid(tx, tenantId);
  const initialAssignee = input.assignedTo ?? input.fallbackAssignee ?? null;

  const doorFields = input.extraLeadFields ?? {};
  const [created] = await tx
    .insert(leads)
    .values({
      // Door-specific columns (custom fields, webhook status, owner, ...) go
      // first; the defaults below only fill what the door left unset, and the
      // identity/link fields are re-asserted last.
      ...doorFields,
      tenantId,
      firstName: input.firstName?.trim() || 'Unknown',
      lastName: input.lastName?.trim() || '',
      email,
      phone: input.phone?.trim() || null,
      title: input.title || null,
      companyName: input.companyName?.trim() || null,
      companyId: companyId ?? resolved.companyId,
      source,
      leadStatus: (doorFields.leadStatus as string) ?? 'new',
      lifecycleStage: (doorFields.lifecycleStage as string) ?? 'lead',
      formId: input.formId || null,
      tags: mergeTags(null, input.tags),
      notes: input.message || null,
      assignedTo: initialAssignee,
      createdBy: actorId ?? undefined,
      lastActivityAt: new Date(),
      contactId: resolved.contactId,
      leadOid,
    })
    .returning({ id: leads.id, assignedTo: leads.assignedTo });

  if (!created) throw new Error('Failed to create lead during capture');

  // Assignment rules only decide when the caller did not pick an assignee.
  let assignedTo = created.assignedTo ?? null;
  if (!input.assignedTo) {
    const resolvedAssignment = await resolveAssignee(tx, {
      tenantId,
      entityType: 'lead',
      entityId: created.id,
      context: { location: null, skills: mergeTags(null, input.tags) },
    });
    if (resolvedAssignment && resolvedAssignment.assignedTo !== assignedTo) {
      await tx
        .update(leads)
        .set({ assignedTo: resolvedAssignment.assignedTo })
        .where(and(eq(leads.id, created.id), eq(leads.tenantId, tenantId)));
      assignedTo = resolvedAssignment.assignedTo;
    }
  }

  const provenance = {
    source,
    form_id: input.formId ?? null,
    ...(input.payload ?? {}),
  };

  await tx.insert(leadActivities).values({
    tenantId,
    leadId: created.id,
    performedBy: actorId ?? undefined,
    activityType: 'created',
    description: `Lead captured via ${source}`,
    activityData: provenance,
  });

  await tx.insert(activities).values({
    tenantId,
    userId: actorId ?? undefined,
    leadId: created.id,
    contactId: resolved.contactId,
    entityType: 'lead',
    entityId: created.id,
    eventType: 'lead_created',
    action: 'create',
    description: `Lead captured via ${source}`,
    metadata: provenance,
  });

  return {
    leadId: created.id,
    contactId: resolved.contactId,
    created: true,
    assignedTo,
  };
}
