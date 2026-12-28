/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { logError } from '@/lib/errors-server';
/**
 * Public lead capture endpoint — no auth required.
 * Accepts leads from embedded forms, landing pages, etc.
 * Requires tenant_id or api_key to route the lead to the correct org.
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { tenants, plans, forms, formSubmissions, contacts } from '@/drizzle/schema';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { checkRateLimit } from '@/lib/rate-limit';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { isEntityId } from '@/lib/id';
import { createNotification } from '@/lib/notifications';
import { fireWebhooks } from '@/lib/webhooks';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { captureLead } from '@/lib/leads/capture';

const leadSubmitSchema = z.object({
  first_name: z.string().max(200).optional().default(''),
  last_name: z.string().max(200).optional().default(''),
  email: z.string().email('Invalid email address').max(320),
  phone: z.string().max(50).optional().default(''),
  company: z.string().max(200).optional().default(''),
  message: z.string().max(10000).optional().default(''),
  source: z.string().max(200).optional().default('Website Form'),
  tenant_id: z.string().min(1, 'tenant_id is required'),
  form_id: z.string().optional().default(''),
  tags: z.array(z.string().max(100)).max(20).optional().default([]),
});

function escapeHtmlEntities(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export async function POST(request: NextRequest) {
  try {
    // Rate limit: 20 lead submissions per IP per hour
    const limited = await checkRateLimit(request, { action: 'public_lead', max: 20, windowMinutes: 60 });
    if (limited) return limited;

    const body = await readJsonBody(request);
    const validated = validateBody(leadSubmitSchema, body);
    if (validated instanceof NextResponse) return validated;
    const {
      first_name,
      last_name,
      email,
      phone,
      company,
      message,
      source,
      tenant_id,
      form_id,
      tags,
    } = validated.data;

    const safeFirst = escapeHtmlEntities(first_name);
    const safeLast = escapeHtmlEntities(last_name);
    const safeCompany = escapeHtmlEntities(company);
    const safeMessage = escapeHtmlEntities(message);
    const safeSource = escapeHtmlEntities(source);

    // Verify tenant exists and is active
    const tenant = await db.query.tenants.findFirst({
      where: and(
        eq(tenants.id, tenant_id),
        sql`${tenants.status} IN ('active', 'trialing')`
      ),
      columns: { id: true, name: true, ownerId: true }
    });

    if (!tenant) {
      return NextResponse.json({ error: 'Invalid or inactive organization' }, { status: 404 });
    }

    // #2334: `form_id` is caller-supplied on an UNAUTHENTICATED endpoint and was
    // never validated two ways. (a) Shape: a non-uuid reached `eq(forms.id, …)`
    // and Postgres answered `22P02 invalid input syntax for type uuid`, which
    // surfaced as a 500 — the same class closed for /api/forms/submit in #2288.
    // (b) Ownership: nothing proved the form belongs to THIS tenant, is active,
    // or is not soft-deleted, so `forms.submissions_count` could be bumped on
    // any foreign form and a submission row could be stamped with a form id from
    // another workspace (the form FK is global, so Postgres accepts the pair).
    // Ownership is checked BEFORE any write for that reason.
    let formTenantId: string | null = null;
    if (form_id) {
      if (!isEntityId(form_id)) {
        return NextResponse.json({ error: 'Invalid form id' }, { status: 400 });
      }
      // #3163: `forms` is FORCE-RLS'd against `app.current_tenant`, which the pool
      // pins to '' for a caller with no session — contextless this read returned
      // nothing and the endpoint answered 404 "Invalid or inactive form" for a
      // form that is active and DOES belong to this tenant. The tenant was
      // proven to exist and be active above, so this ownership check runs in that
      // tenant's context (the #2446 shape); no public read policy is needed here,
      // because unlike /api/forms/submit the caller already named the workspace.
      const form = await withTenantContext(tenant_id, NO_USER_SENTINEL, tx =>
        tx.query.forms.findFirst({
          where: and(
            eq(forms.id, form_id),
            eq(forms.tenantId, tenant_id),
            eq(forms.isActive, true),
            isNull(forms.deletedAt),
          ),
          columns: { id: true, tenantId: true },
        }));
      if (!form) {
        return NextResponse.json({ error: 'Invalid or inactive form' }, { status: 404 });
      }
      formTenantId = form.tenantId;
    }

    // Check contact limit before inserting
    const limitCheck = await db
      .select({ 
        currentContacts: tenants.currentContacts,
        maxContacts: plans.maxContacts
      })
      .from(tenants)
      .innerJoin(plans, eq(plans.id, tenants.planId))
      .where(eq(tenants.id, tenant_id))
      .then(res => res[0]);

    if (limitCheck && limitCheck.maxContacts != null && limitCheck.maxContacts > 0 && (limitCheck.currentContacts || 0) >= limitCheck.maxContacts) {
      // Still return success to the visitor, just don't insert
      return NextResponse.json({ ok: true, message: 'Thank you! We will be in touch.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    // #1142: this holds a LEAD id (leads.id) throughout.
    let leadId!: string;

    // #3163: the capture write runs in the caller-named workspace's context —
    // proven to exist and be active above. On the bare pool every statement in
    // this transaction died on 42501 (`leads`, `companies`, `form_submissions`
    // and `lead_activities` are all FOR ALL-policyed with no separate WITH
    // CHECK, so their USING validates new rows), which is why public lead
    // capture answered 500 rather than saving. Same fix as #2446's portal writes.
    await withTenantContext(tenant_id, NO_USER_SENTINEL, async (tx) => {
      // #4623: one capture adapter for every door. It serializes concurrent
      // submissions for the same (tenant, email), dedupes against leads,
      // resolves-or-creates the contact and its company (the resolver owns the
      // contact counter), applies assignment rules and records the history.
      const captured = await captureLead(tx, {
        tenantId: tenant_id,
        source: safeSource,
        email: normalizedEmail,
        firstName: safeFirst,
        lastName: safeLast,
        phone: phone.trim() || null,
        companyName: safeCompany.trim() || null,
        message: safeMessage || null,
        tags: Array.isArray(tags) ? tags : [],
        formId: form_id || null,
        fallbackAssignee: tenant.ownerId,
        reactivate: true,
        payload: { form_id: form_id || null, public_capture: true },
      });
      leadId = captured.leadId;

      // #2334: the submission is recorded inside the capture transaction, on
      // both the new-lead and repeat-submission path, so a submission that
      // cannot be written does not leave a half-captured lead behind. The
      // counter bump carries the tenant predicate.
      if (form_id && formTenantId) {
        await tx.insert(formSubmissions).values({
          tenantId: formTenantId,
          formId: form_id,
          data: { first_name: safeFirst, last_name: safeLast, email: normalizedEmail, phone: phone.trim(), company: safeCompany, message: safeMessage, source: safeSource },
        });

        await tx.update(forms)
          .set({ submissionsCount: sql`${forms.submissionsCount} + 1` })
          .where(and(eq(forms.id, form_id), eq(forms.tenantId, formTenantId)));
      }
    });

    // Notify workspace owner about new lead
    if (tenant.ownerId && leadId) {
      await createNotification({
        userId: tenant.ownerId,
        tenantId: tenant_id,
        type: 'contact_assigned',
        title: `New lead: ${safeFirst || ''} ${safeLast || email}`.trim(),
        body: `Via ${safeSource}${safeMessage ? ` — "${safeMessage.slice(0, 80)}"` : ''}`,
        link: `/tenant/leads/${leadId}`,
      }).catch((err) => logError({ error: err, context: 'leads/public async side-effect' }));
    }

    // Fire webhooks
    // Detached on purpose (#5177): fireWebhooks runs on a FRESH pinned connection (withFreshTenantPin).
    // Awaiting it here held this request's connection while waiting for a second one, so under
    // concurrency every request held one and waited for another and the pool starved (500s; writes
    // that had committed were reported as failures). Delivery itself is the BullMQ `webhooks` worker.
    void fireWebhooks(tenant_id, 'contact.created', { // lead captured
      id: leadId, 
      email: email.trim(),
      name: `${safeFirst || ''} ${safeLast || ''}`.trim(),
      source: safeSource,
    }).catch((err) => logError({ error: err, context: 'leads/public async side-effect' }));

    return NextResponse.json({
      ok: true,
      lead_id: leadId,
      message: 'Thank you! We will be in touch.',
    }, { status: 201 });

 
 
  } catch (err) {
    logError({ error: err, context: 'leads/public' }).catch((err) => logError({ error: err, context: 'leads/public async side-effect' }));
    // Internal errors must NOT fake success (#1109): the caller's data was not
    // saved, so report failure. Anti-enumeration masking only applies to
    // validation-style checks (e.g. GET email-existence below), never to
    // internal server errors.
    return NextResponse.json(
      { ok: false, error: 'Something went wrong. Please try again later.' },
      { status: 500 }
    );
  }
}

// GET — check if an email already exists in a workspace (for form validation)
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const email = searchParams.get('email')?.trim().toLowerCase();
    const tenant_id = searchParams.get('tenant_id');

    // #3295: this endpoint answers one unauthenticated boolean — "is this person
    // an active contact of workspace X" — and `tenant_id` is published in every
    // embedded form, so without a limit the enumeration cost per record is one
    // cheap GET with no backoff. POST in this file has had a per-IP budget since
    // #1154; the GET had none. The caller budget comes before the parameter
    // check on purpose: a probe with no email is still a probe, and answering it
    // for free leaves the endpoint's cheapest request un-throttled.
    const byCaller = await checkRateLimit(request, { action: 'lead_exists', max: 10, windowMinutes: 60 });
    if (byCaller) return byCaller;

    if (!email || !tenant_id) {
      return NextResponse.json({ exists: false });
    }

    // The id arrives from a query string and names both a workspace and, one line
    // later, a counter key. Anything that is not an id shape is refused here, so
    // it can reach neither.
    if (!isEntityId(tenant_id)) {
      return NextResponse.json({ exists: false });
    }

    // A second budget, spent against the workspace being probed rather than the
    // address probing it: an attacker rotating addresses stays under every
    // per-IP cap while the workspace he is harvesting runs out of quota — and a
    // different workspace's form visitors are untouched by that either.
    const byWorkspace = await checkRateLimit(request, {
      action: 'lead_exists_tenant',
      max: 60,
      windowMinutes: 60,
      scopeKey: tenant_id,
    });
    if (byWorkspace) return byWorkspace;

    const contact = await withTenantContext(tenant_id, NO_USER_SENTINEL, tx =>
      tx.query.contacts.findFirst({
        where: and(
          eq(contacts.tenantId, tenant_id),
          eq(sql`lower(${contacts.email})`, email),
          eq(contacts.isArchived, false)
        ),
        columns: { id: true }
      }));

    return NextResponse.json({ exists: !!contact });
  } catch {
    return NextResponse.json({ exists: false });
  }
}
