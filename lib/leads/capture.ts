/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One capture path for every inbound lead (#4623).
 *
 * Capture used to be four unrelated writes: public forms wrote a contact and
 * an activity, chat conversion wrote a contact but returned its id as a
 * `leadId`, inbound webhooks wrote whatever entity the sender named, and the
 * public lead endpoint wrote a lead with no contact link. Only the last one
 * fed the lead pipeline that owns scoring, assignment and routing.
 *
 * This adapter is the shared intake for the channel handlers. It:
 *  - normalises the payload once (email lower-cased/trimmed, names trimmed),
 *  - de-duplicates the contact through `resolveOrCreateContactForLead`, which
 *    already owns the email merge and the `tenants.current_contacts` bump,
 *  - de-duplicates the lead by tenant + e-mail, so a repeat submission from the
 *    same person updates the existing lead instead of creating a second one,
 *  - applies the tenant's assignment rules through `resolveAssignee`,
 *  - records the capture in `lead_activities` and `activities` (both already
 *    exist), so the lead's history is not invented separately per channel.
 *
 * It takes an already tenant-bound transaction: the caller decides how the RLS
 * context is established (`withTenantContext` for public form/chat entry
 * points, an authenticated route's own transaction elsewhere). No new table or
 * migration is involved.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { activities, leadActivities, leads } from '@/drizzle/schema';
import type { RlsTransaction } from '@/lib/db/rls';
import { resolveOrCreateContactForLead } from '@/lib/contacts/resolve';
import { resolveAssignee } from '@/lib/assignment-resolver';

/** The channels that feed capture. Stored on `leads.source`. */
const SOURCE_ALIASES: Record<string, string> = {
  live_chat: 'chat',
  chat_widget: 'chat',
  chat: 'chat',
  public_form: 'form',
  website_form: 'form',
  form: 'form',
  inbound_webhook: 'webhook',
  webhook: 'webhook',
  csv: 'import',
  api: 'api',
  manual: 'manual',
};

/**
 * Fold a channel label onto one vocabulary. Unknown labels are kept (lower-
 * cased) rather than dropped: `leads.source` is free text and an integration
 * name is still more useful than 'unknown'.
 */
export function normalizeCaptureSource(source: string | null | undefined): string {
  const key = (source ?? '').trim().toLowerCase();
  if (!key) return 'unknown';
  return SOURCE_ALIASES[key] ?? key;
}

export interface CaptureLeadInput {
  tenantId: string;
  /**
   * The acting user, or null for an anonymous entry point (public form, chat
   * visitor). Never a sentinel: `created_by`, `owner_id`, `assigned_to` and the
   * activity actor columns are FKs to `users`.
   */
  actorId?: string | null;
  /** Channel label, normalised by `normalizeCaptureSource`. */
  source: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  companyName?: string | null;
  notes?: string | null;
  /** A contact the caller already resolved (forms own their contact upsert). */
  contactId?: string | null;
  /** Explicit assignee. When absent the tenant's assignment rules decide. */
  assignedTo?: string | null;
  formId?: string | null;
  tags?: string[];
  /** Extra capture detail kept in `leads.metadata` (never credentials). */
  metadata?: Record<string, unknown>;
  /** Set false to skip the assignment engine (e.g. a caller replaying a lead). */
  applyAssignment?: boolean;
}

export interface CaptureLeadResult {
  leadId: string;
  contactId: string | null;
  isNewLead: boolean;
  isNewContact: boolean;
  assignedTo: string | null;
}

/**
 * Capture one inbound lead inside `tx`. Idempotent on (tenant, e-mail): the
 * same person submitting through a second channel returns the same lead.
 */
export async function captureLead(
  tx: RlsTransaction,
  input: CaptureLeadInput
): Promise<CaptureLeadResult> {
  const {
    tenantId,
    actorId = null,
    source,
    firstName,
    lastName,
    phone,
    companyName,
    notes,
    formId,
    tags,
    metadata,
    applyAssignment = true,
  } = input;

  const email = input.email?.trim().toLowerCase() || null;
  const normalizedSource = normalizeCaptureSource(source);
  const now = new Date();

  // 1. Contact: reuse the shared resolver so email merge and the counter stay
  //    owned in one place. Forms already resolved theirs, so they pass it in.
  let contactId = input.contactId ?? null;
  let isNewContact = false;
  if (!contactId) {
    const resolved = await resolveOrCreateContactForLead(tx, tenantId, actorId, {
      firstName: firstName ?? null,
      lastName: lastName ?? null,
      email,
      phone: phone ?? null,
      companyName: companyName ?? null,
      source: normalizedSource,
      tags: tags ?? null,
      internalNotes: notes ?? null,
      assignedTo: input.assignedTo ?? null,
    });
    contactId = resolved.contactId;
    isNewContact = resolved.isNewContact;
  }

  // 2. Lead: de-duplicate by tenant + e-mail (case-insensitive, live rows).
  const existingLead = email
    ? await tx.query.leads.findFirst({
        where: and(
          eq(leads.tenantId, tenantId),
          eq(sql`lower(${leads.email})`, email),
          isNull(leads.deletedAt)
        ),
        columns: {
          id: true,
          contactId: true,
          assignedTo: true,
          tags: true,
          formSubmissionsCount: true,
        },
      })
    : undefined;

  const leadMetadata = {
    capture: {
      source: normalizedSource,
      form_id: formId ?? null,
      ...(metadata ?? {}),
    },
  };

  if (existingLead) {
    const mergedTags = Array.from(new Set([...(existingLead.tags ?? []), ...(tags ?? [])]));
    await tx.update(leads)
      .set({
        contactId: existingLead.contactId ?? contactId,
        tags: mergedTags,
        formSubmissionsCount: formId
          ? sql`COALESCE(${leads.formSubmissionsCount}, 0) + 1`
          : existingLead.formSubmissionsCount,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(and(eq(leads.id, existingLead.id), eq(leads.tenantId, tenantId)));

    return {
      leadId: existingLead.id,
      contactId: existingLead.contactId ?? contactId,
      isNewLead: false,
      isNewContact,
      assignedTo: existingLead.assignedTo ?? null,
    };
  }

  // 3. New lead. No lead_oid here: allocation locks the tenant row, and public
  //    capture must not serialise every submission on that lock. The column is
  //    nullable and the public lead endpoint leaves it null too.
  const [created] = await tx.insert(leads).values({
    tenantId,
    firstName: firstName?.trim() || 'Unknown',
    lastName: lastName?.trim() || '',
    email,
    phone: phone?.trim() || null,
    companyName: companyName?.trim() || null,
    source: normalizedSource,
    leadStatus: 'new',
    lifecycleStage: 'lead',
    contactId,
    formId: formId ?? null,
    notes: notes ?? null,
    tags: tags ?? [],
    assignedTo: input.assignedTo ?? null,
    createdBy: actorId,
    ownerId: actorId,
    lastActivityAt: now,
    metadata: leadMetadata,
  }).returning({ id: leads.id });

  if (!created) throw new Error('Failed to capture lead');

  // 4. Assignment rules run after the row exists (they log against its id).
  let assignedTo = input.assignedTo ?? null;
  if (!assignedTo && applyAssignment) {
    const resolved = await resolveAssignee(tx, {
      tenantId,
      entityType: 'lead',
      entityId: created.id,
      context: { skills: tags ?? null },
    });
    if (resolved) {
      await tx.update(leads)
        .set({ assignedTo: resolved.assignedTo })
        .where(and(eq(leads.id, created.id), eq(leads.tenantId, tenantId)));
      assignedTo = resolved.assignedTo;
    }
  }

  // 5. History: one creation entry per lead, in the legacy lead timeline and
  //    in the unified contact timeline. Repeats update the lead above instead
  //    of appending a second "created" row.
  await tx.insert(leadActivities).values({
    tenantId,
    leadId: created.id,
    performedBy: actorId,
    activityType: 'created',
    description: `Lead captured via ${normalizedSource}`,
    activityData: { source: normalizedSource, contact_id: contactId, form_id: formId ?? null },
  });

  await tx.insert(activities).values({
    tenantId,
    userId: actorId,
    contactId,
    leadId: created.id,
    entityType: 'lead',
    entityId: created.id,
    eventType: 'lead_created',
    action: 'create',
    description: `Lead captured via ${normalizedSource}`,
    metadata: { source: normalizedSource, form_id: formId ?? null },
  });

  return {
    leadId: created.id,
    contactId,
    isNewLead: true,
    isNewContact,
    assignedTo,
  };
}
