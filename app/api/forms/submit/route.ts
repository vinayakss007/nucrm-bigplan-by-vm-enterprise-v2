/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { forms, tenants, contacts, formSubmissions, activities } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { withFormLookupContext } from '@/lib/db/form-capture-context';
import { z } from 'zod';
import { checkRateLimit } from '@/lib/rate-limit';
import { createNotification } from '@/lib/notifications';
import { fireWebhooks } from '@/lib/webhooks';
import { syncCalculatedFields } from '@/lib/formula/sync';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { findMissingRequiredFields } from '@/lib/forms/field-shape';
import { isEntityId } from '@/lib/id';
import { clientDbErrorResponse } from '@/lib/api/db-client-error';
import { captureLead } from '@/lib/leads/capture';
import { triageFormSubmission } from '@/lib/forms/triage';
import { lockTenantRow } from '@/lib/db/tenant-lock';
import { isTenantServingPublicForms } from '@/lib/forms/public-tenant-status';

const formSubmitSchema = z.object({
  form_id: z.string().min(1, 'Form ID is required'),
  data: z.record(z.string(), z.unknown()).optional().default({}),
  values: z.record(z.string(), z.unknown()).optional().default({}),
});

// #1160: required-field checker. #2287: the implementation now lives in
// lib/forms/field-shape so every consumer (submit, embed widget, analytics,
// public render paths) honors BOTH stored field shapes — legacy `{ key }` and
// API-created `{ id }`. Re-exported for the existing #1160 unit tests/callers.
export { findMissingRequiredFields };

/**
 * Escape HTML entities in a string to prevent XSS when values are rendered.
 */
function escapeHtmlEntities(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/**
 * Recursively sanitize all string values in an object to prevent stored XSS.
 * Handles nested objects and arrays at any depth.
 */
function sanitizeFormData(data: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') {
      sanitized[key] = escapeHtmlEntities(value);
    } else if (Array.isArray(value)) {
      sanitized[key] = value.map(item => {
        if (typeof item === 'string') return escapeHtmlEntities(item);
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          return sanitizeFormData(item as Record<string, unknown>);
        }
        return item;
      });
    } else if (value !== null && typeof value === 'object') {
      // Recurse into nested objects to sanitize deeply nested string values
      sanitized[key] = sanitizeFormData(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export async function POST(req: NextRequest) {
  try {
    // 1. Rate Limiting (IP-based)
    const limited = await checkRateLimit(req, { action: 'form_submit', max: 10, windowMinutes: 60 });
    if (limited) return limited;

    // #1160: malformed JSON is a client error (400), not a 500.
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON in request body' }, { status: 400 });
    }
    const validated = validateBody(formSubmitSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { form_id, data: d1, values: d2 } = v;

    // #2288: form_id is cast to a Postgres uuid by the query below, and a
    // shape that cannot name one (e.g. "abc", quoted or path-ish strings)
    // raised `invalid input syntax for type uuid` and surfaced as a 500 on
    // this public endpoint. isEntityId accepts classic uuids AND the app's
    // legacy 5/6-prefixed seeded ids (same permissive shape Postgres
    // itself accepts — no RFC-9562 version/variant check, see #2286).
    if (!isEntityId(form_id)) {
      return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
    }

    const rawFormData = Object.keys(d1).length > 0 ? d1 : d2;
    const formData = sanitizeFormData(rawFormData as Record<string, unknown>);

    // 2. Fetch form and tenant context
    //
    // #3163: this handler answers an ANONYMOUS caller, so it had no tenant
    // context, and `forms` is FORCE-RLS'd against `app.current_tenant` — which
    // lib/db/pool.ts:241 pins to '' on every checkout. The read below therefore
    // returned ZERO rows for a published, active form and this endpoint answered
    // 404 "Form not found or inactive" for every real submission. #2446's class,
    // in a directory its sweep never covered. The lookup context (migration 0122's
    // shape) makes exactly one form row visible; the tenant-scoped work that
    // follows runs under withTenantContext(), the way #2446's own routes do.
    const formResult = await withFormLookupContext(form_id, tx => tx.select({
      id: forms.id,
      tenantId: forms.tenantId,
      name: forms.name,
      isActive: forms.isActive,
      fields: forms.fields,
      settings: forms.settings,
      owner_id: tenants.ownerId,
      tenant_status: tenants.status,
      trial_ends_at: tenants.trialEndsAt,
      tenant_deleted_at: tenants.deletedAt,
    })
    .from(forms)
    .innerJoin(tenants, eq(tenants.id, forms.tenantId))
    .where(and(eq(forms.id, form_id), eq(forms.isActive, true)))
    .limit(1));

    const form = formResult[0];

    if (!form) {
      return NextResponse.json({ error: 'Form not found or inactive' }, { status: 404 });
    }

    // A suspended, cancelled, soft-deleted or expired-trial workspace takes no
    // submissions: same rule and same answer as the public form GET
    // (lib/forms/public-tenant-status.ts). The check runs before triage and the
    // capture transaction, so a refused workspace gets no AI call, no writes,
    // no webhooks and no automations.
    if (!isTenantServingPublicForms({
      status: form.tenant_status, trialEndsAt: form.trial_ends_at, deletedAt: form.tenant_deleted_at,
    })) {
      return NextResponse.json(
        { error: 'This form is temporarily unavailable', code: 'TENANT_NOT_ACTIVE' },
        { status: 403 }
      );
    }

    // #1160: validate the form's own required fields and return 400 (with the
    // list of missing fields) instead of proceeding with incomplete data (which
    // previously succeeded silently or surfaced as a 500 downstream).
    const missing = findMissingRequiredFields(form.fields, formData);
    if (missing.length > 0) {
      return NextResponse.json(
        { error: 'Missing required fields', fields: missing },
        { status: 400 }
      );
    }

    // 3. Process contact creation/update
    const email = String(formData.email || formData.email_address || formData.Email || '').trim().toLowerCase();
    const message = String(formData.message || formData.notes || formData.Message || '');
    const name = String(formData.name || '');
    const firstName = String(formData.first_name || name.split(' ')[0] || 'Unknown');
    const lastName = String(formData.last_name || name.split(' ').slice(1).join(' ') || 'Lead');
    const phone = String(formData.phone || formData.phone_number || '');
    // #4691: advisory triage (spam / intent), AI with a keyword fallback. The
    // lead is always captured; the result rides the capture metadata and the
    // contact.created webhook so a workflow can route on it.
    const triage = await triageFormSubmission({
      tenantId: form.tenantId,
      text: [message, ...Object.values(formData).filter((value): value is string => typeof value === 'string')].join('\n'),
    });
    let contactId: string | null = null;
    let capturedLeadId: string | null = null;

    await withTenantContext(form.tenantId, NO_USER_SENTINEL, async (tx) => {
      await lockTenantRow(tx, form.tenantId);
      if (email) {
        // #1130: read within the transaction (tx.query, not db.query) so the
        // existence check and the insert below see a consistent snapshot and
        // concurrent submissions with the same email don't create duplicates.
        const existing = await tx.query.contacts.findFirst({
          where: and(eq(contacts.tenantId, form.tenantId), eq(contacts.email, email), isNull(contacts.deletedAt)),
          // #2459: only these two are read below (`existing.id`, `existing.tags`).
          // Without the projection this ran `SELECT *` over the 55 columns
          // `drizzle/schema/crm.ts` declares for `contacts` — `ownerNotes` and
          // `customFields` among them — inside a handler the edge lets through
          // with no session at all (#2459).
          columns: { id: true, tags: true },
        });

        if (existing) {
          contactId = existing.id;
          const currentTags = (existing.tags as string[]) || [];
          const newTags = Array.from(new Set([...currentTags, 'Form Submission', `Form: ${form.name}`]));
          
          await tx.update(contacts)
            .set({ tags: newTags, updatedAt: new Date() })
            .where(eq(contacts.id, contactId));

          await tx.insert(activities).values({
            tenantId: form.tenantId,
            contactId: contactId,
            eventType: 'note',
            metadata: { 
              message: `Form "${form.name}" submitted again`,
              form_id: form.id, 
              ...formData 
            },
            entityType: 'contact',
            entityId: contactId,
            action: 'form_submission',
            description: `Submitted form "${form.name}"`
          });
        } else {
          const [newContact] = await tx.insert(contacts)
            .values({
              tenantId: form.tenantId,
              firstName,
              lastName,
              email,
              phone,
              leadStatus: 'new',
              leadSource: `Form: ${form.name}`,
              notes: message,
              tags: ['New Lead', 'Form Submission', `Form: ${form.name}`]
            })
            .returning({ id: contacts.id });
          
          contactId = newContact?.id || null;

          if (contactId) {
            await tx.insert(activities).values({
              tenantId: form.tenantId,
              contactId: contactId,
              eventType: 'note',
              metadata: {
                message: `Initial capture via form "${form.name}"`,
                form_id: form.id,
                ...formData
              },
              entityType: 'contact',
              entityId: contactId,
              action: 'form_submission',
              description: `Captured via form "${form.name}"`
            });
            // Increment contact counter for newly created contact
            await tx.update(tenants)
              .set({ currentContacts: sql`${tenants.currentContacts} + 1` })
              .where(eq(tenants.id, form.tenantId));
          }
        }
      }

      // #4623: every inbound channel feeds the same capture adapter. The
      // contact above stays this route's job; capture links a lead to it,
      // de-duplicates by e-mail and runs the tenant's assignment rules.
      // `capture_as: 'contact'` in the form settings preserves the old
      // contact-only behavior for forms that opt out of lead capture.
      if (email && contactId && (form.settings as Record<string, unknown>)?.capture_as !== 'contact') {
        const captured = await captureLead(tx, {
          tenantId: form.tenantId,
          actorId: null,
          source: 'form',
          email,
          firstName,
          lastName,
          phone,
          notes: message || null,
          contactId,
          formId: form.id,
          metadata: { form_name: form.name, triage },
        });
        capturedLeadId = captured.leadId;
      }

      // 4. Record the submission
      await tx.insert(formSubmissions).values({
        tenantId: form.tenantId,
        formId: form.id,
        contactId,
        data: formData,
        submittedBy: req.headers.get('x-forwarded-for')?.split(',')[0] || null
      });

      // 5. Update submission count
      // #2222: no .catch() inside the transaction — in Postgres ANY
      // failed statement aborts the whole tx, so a swallowed error here
      // either poisoned the statements before it or turned the eventual
      // COMMIT into a silent ROLLBACK while the caller still answered
      // ok:true. A counter update failing now fails the submission loudly.
      await tx.update(forms)
        .set({ submissionsCount: sql`${forms.submissionsCount} + 1` })
        .where(eq(forms.id, form.id));
    });

    // Save message as a separate note if present — non-critical, so it runs
    // AFTER commit on the regular pool (#2222): its failure must not abort
    // the transaction that carries the lead itself.
    //
    // #3163: it still needs its OWN tenant context — the one above died with its
    // transaction — because `activities` is FOR ALL-policyed and a contextless
    // insert here is a 42501. The catch stays OUTSIDE the context: #2222's rule
    // is that a .catch() inside a transaction turns an aborted tx into a silent
    // rollback, and this write is deliberately the one that must not be able to
    // undo the submission.
    if (contactId && message) {
      const noteContactId = contactId;
      await withTenantContext(form.tenantId, NO_USER_SENTINEL, tx => tx.insert(activities).values({
        tenantId: form.tenantId,
        contactId: noteContactId,
        eventType: 'note',
        metadata: {
          message: message,
          form_id: form.id,
          form_name: form.name
        },
        entityType: 'contact',
        entityId: noteContactId,
        action: 'form_message',
        description: `Sent message via form "${form.name}"`
      })).catch(err => void logError({ error: err, context: 'forms/submit save-note', tenantId: form.tenantId, level: 'warning' }));
    }


    // 6. Trigger Calculations & Automations
    if (contactId) {
      // Recalculate formula fields for the contact.
      //
      // #2459: WHOLE ROW BY DESIGN — do not "fix" this into a column projection.
      // `fullContact` is not a candidate for a response (nothing in this handler
      // serializes it); it is the *input* to a tenant-authored formula engine:
      // syncCalculatedFields (lib/formula/sync.ts:18) takes `recordData:
      // Record<string, unknown>` and at :43 evaluates every `custom_field_defs`
      // row with is_calculated against it, referencing arbitrary contact columns
      // by name. Narrowing this read does not throw and does not fail typecheck —
      // `Record<string, unknown>` accepts any object — the engine just reads
      // `undefined` for whatever was left out, `evaluate` returns null, the field
      // is skipped, and this contact's stored calculated values quietly go stale.
      // Silent data corruption, which is worse than the leak this rule exists to
      // prevent. See #2459 for the inventory of the anonymous-surface reads and
      // why this one is the only exception.
      //
      // #3163: this read needs the tenant context too. Contextless it returned
      // undefined for a contact this same request had just written, so
      // `syncCalculatedFields` never ran at all — another of this issue's
      // silent-zero-row failures rather than a loud one.
      const capturedContactId = contactId;
      // row-projection-exempt: #2459 whole-row by design — `fullContact` feeds
      //   syncCalculatedFields, which reads arbitrary contact columns by name.
      const fullContact = await withTenantContext(form.tenantId, NO_USER_SENTINEL, tx =>
        tx.query.contacts.findFirst({
          where: eq(contacts.id, capturedContactId)
        }));
      if (fullContact) {
        await syncCalculatedFields(form.tenantId, 'contact', contactId, fullContact);
      }

      // Trigger "Form Submitted" webhook/automation
      // Detached on purpose (#5177): fireWebhooks runs on a FRESH pinned connection (withFreshTenantPin).
      // Awaiting it here held this request's connection while waiting for a second one, so under
      // concurrency every request held one and waited for another and the pool starved (500s; writes
      // that had committed were reported as failures). Delivery itself is the BullMQ `webhooks` worker.
      void fireWebhooks(form.tenantId, 'contact.created', { 
        form_id: form.id, 
        form_name: form.name,
        contact_id: contactId,
        lead_id: capturedLeadId,
        triage,
        ...formData 
      }).catch(err => void logError({ error: err, context: 'forms/submit fire-webhooks', tenantId: form.tenantId, level: 'warning' }));

      // WORKFLOW-C: `form.submitted` was in the workflow vocabulary but nothing
      // dispatched it, so a workflow on that trigger never ran (#4624).
      const { scheduleAutomations } = await import('@/lib/automation/schedule');
      scheduleAutomations({
        tenantId: form.tenantId,
        event: 'form.submitted',
        data: { form_id: form.id, form_name: form.name, contact_id: contactId, ...formData },
        contactId,
      }).catch(err => void logError({ error: err, context: 'forms/submit scheduleAutomations form.submitted', tenantId: form.tenantId, level: 'warning' }));

      // Notify owner
      if (form.owner_id) {
        await createNotification({
          userId: form.owner_id,
          tenantId: form.tenantId,
          type: 'system',
          title: triage.spam ? `Possible spam: ${form.name}` : `New Lead: ${form.name}`,
          body: `A new response was submitted by ${email || 'anonymous user'}. Intent: ${triage.intent}.${triage.spam ? ` Flagged as possible spam (${triage.reason}).` : ''}`,
          link: `/tenant/contacts/${contactId}`
        }).catch(err => void logError({ error: err, context: 'forms/submit owner-notification', tenantId: form.tenantId, level: 'warning' }));
      }
    }

    return NextResponse.json({ 
      ok: true, 
      message: (form.settings as Record<string, unknown>)?.success_message as string || 'Thank you! Your submission has been received.' 
    });

 
 
  } catch (err) {
    // #2288: residual DB client errors (22P02 uuid cast, FK, unique, check)
    // map to 4xx via the shared classifier before this route's literal 500;
    // only the message is exposed, never the driver/SQL detail.
    const clientErr = clientDbErrorResponse(err, 'POST');
    if (clientErr) return clientErr;
    void logError({ error: err, context: 'forms/submit' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}


