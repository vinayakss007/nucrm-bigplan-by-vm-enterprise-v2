/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { csvImportSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { leads, leadActivities, activities, tenants, plans } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { checkRateLimit } from '@/lib/rate-limit';
import { resolveOrCreateContactForLead } from '@/lib/contacts/resolve';
import { generateLeadOid, isLeadOidCollision } from '@/lib/leads/oid';
import { logAudit } from '@/lib/audit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { dataTransferRowLimit, dataTransferLimitMessage } from '@/lib/import/limits';
import { apiFail } from '@/lib/api/api-envelope';
import { enforceFieldWrite } from '@/lib/rbac/enforce';
import { parseCsv as parseCSV } from '@/lib/import/csv';
import { presentOnly, memoAssigneeCheck } from '@/lib/import/update-existing';
import { importUpdateDenial } from '@/lib/import/update-existing-auth';
import { hasActiveMembership } from '@/lib/auth/api-key-membership';
import { withTenantContext } from '@/lib/db/rls';


// Map CSV headers to leads table columns
const LEAD_COLUMN_MAP: Record<string, string> = {
  // Names
  'first_name': 'firstName', 'firstname': 'firstName', 'first name': 'firstName',
  'last_name': 'lastName', 'lastname': 'lastName', 'last name': 'lastName', 'surname': 'lastName',
  'full_name': 'fullName', 'fullname': 'fullName', 'name': 'firstName',
  // Contact
  'email': 'email', 'email_address': 'email', 'emailaddress': 'email',
  'phone': 'phone', 'phone_number': 'phone', 'mobile': 'mobile', 'telephone': 'phone',
  // Title & Department
  'job_title': 'title', 'title': 'title', 'position': 'title', 'role': 'title',
  'department': 'department', 'dept': 'department',
  // Company
  'company_name': 'companyName', 'company': 'companyName', 'organization': 'companyName', 'org': 'companyName',
  'company_size': 'companySize', 'companysize': 'companySize', 'company size': 'companySize', 'size': 'companySize',
  'company_industry': 'companyIndustry', 'industry': 'companyIndustry',
  'company_website': 'website', 'companywebsite': 'website',
  'company_annual_revenue': 'value', 'annualrevenue': 'value', 'revenue': 'value',
  // Lead info
  'lead_source': 'source', 'source': 'source',
  'lead_status': 'leadStatus', 'status': 'leadStatus',
  'lifecycle_stage': 'lifecycleStage', 'stage': 'lifecycleStage',
  'score': 'score', 'rating': 'score', 'lead_score': 'score',
  // BANT
  'budget': 'budget', 'budget_amount': 'budget',
  'budget_currency': 'budgetCurrency', 'currency': 'budgetCurrency',
  'authority_level': 'authorityLevel', 'authority': 'authorityLevel',
  'need_description': 'needDescription', 'need': 'needDescription', 'pain_point': 'needDescription', 'painpoint': 'needDescription',
  'timeline': 'timeline', 'purchase_timeline': 'timeline', 'timeline_target_date': 'timelineTargetDate',
  // Product
  'product_id': 'productId', 'product': 'productId',
  // Assignment
  'assigned_to': 'assignedTo', 'owner': 'assignedTo', 'owner_id': 'assignedTo',
  // Address
  'country': 'country', 'state': 'state', 'province': 'state', 'region': 'state',
  'city': 'city', 'postal_code': 'postalCode', 'zipcode': 'postalCode', 'zip': 'postalCode',
  'address_line1': 'addressLine1', 'address': 'addressLine1', 'street': 'addressLine1',
  // Social & Web
  'website': 'website', 'url': 'website',
  'linkedin_url': 'linkedinUrl', 'linkedin': 'linkedinUrl',
  'twitter_handle': 'twitterHandle', 'twitter': 'twitterHandle',
  'facebook_url': 'facebookUrl', 'facebook': 'facebookUrl',
  // UTM & Tracking
  'utm_source': 'utmSource', 'utm_medium': 'utmMedium', 'utm_campaign': 'utmCampaign',
  // Other
  'notes': 'internalNotes', 'note': 'internalNotes', 'description': 'internalNotes', 'comments': 'internalNotes',
  'internal_notes': 'internalNotes', 'internalnotes': 'internalNotes',
  'tags': 'tags', 'tag': 'tags',
};

const VALID_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted', 'lost', 'nurturing'];
const VALID_LIFECYCLES = ['visitor', 'lead', 'marketing_qualified_lead', 'sales_qualified_lead', 'opportunity', 'customer', 'evangelist'];
const VALID_AUTHORITY = ['decision_maker', 'influencer', 'user', 'unknown'];

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await checkRateLimit(request, { action: 'lead_csv_import', max: 10, windowMinutes: 60 });
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'leads.import' as string);
    if (deny) return deny;

    const rawBody = await readJsonBody(request);
    // #3106 — the gate used to be `importSchema`, which describes a payload no
    // caller sends; every real import died at its 400. Validate the csv shape
    // and use the parsed value.
    const validated = validateBody(csvImportSchema, rawBody);
    if (validated instanceof NextResponse) return validated;

    const { csv, skipDuplicates, updateExisting } = validated.data;

    const rows = parseCSV(csv);
    if (!rows.length) return NextResponse.json({ error: 'No data rows found in CSV' }, { status: 400 });
    const rowLimit = await dataTransferRowLimit(db, ctx.tenantId, 'import');
    if (rows.length > rowLimit) return NextResponse.json(apiFail('PAYLOAD_TOO_LARGE', dataTransferLimitMessage('import', rowLimit)), { status: 413 });

    const results = {
      imported: 0,
      updated: 0,
      skipped: 0,
      newContacts: 0,
      mergedContacts: 0,
      errors: [] as string[],
    };

    // Plan limits check - leads share the contacts pool
    // Wrapped in a transaction with FOR UPDATE to prevent TOCTOU race conditions
    let planLimitExceeded: string | null = null;
    await db.transaction(async (tx) => {
      const [tenantWithPlan] = await tx
        .select({
          currentContacts: tenants.currentContacts,
          maxContacts: plans.maxContacts,
        })
        .from(tenants)
        .innerJoin(plans, eq(plans.id, tenants.planId))
        .where(eq(tenants.id, ctx.tenantId))
        .for('update');

      if (tenantWithPlan && tenantWithPlan.maxContacts != null && ((tenantWithPlan.currentContacts ?? 0) + rows.length) > tenantWithPlan.maxContacts) {
        planLimitExceeded = `Import would exceed plan limit of ${tenantWithPlan.maxContacts} contacts (leads share the contacts pool).`;
      }
    });

    if (planLimitExceeded) {
      return NextResponse.json({ error: planLimitExceeded }, { status: 403 });
    }

    // finder4 #3: `assigned_to` must name an active member of this workspace.
    const isAssignable = memoAssigneeCheck((userId) =>
      withTenantContext(ctx.tenantId, ctx.userId, (tx) => hasActiveMembership(tx, ctx.tenantId, userId)));

    for (const [index, row] of rows.entries()) {
      try {
        // Empty cells are dropped here, so on an update an empty cell means
        // "leave unchanged" (finder4 #3).
        const mappedRaw: Record<string, string> = {};
        for (const [key, val] of Object.entries(row)) {
          const dbCol = LEAD_COLUMN_MAP[key.toLowerCase().trim()];
          if (dbCol && val) mappedRaw[dbCol] = val;
        }

        // #2618 — mirror of the deals import gate (#2615): project the mapped
        // row through the role's write restrictions before it reaches the
        // insert/update. LEAD_COLUMN_MAP emits camelCase props, so normalize
        // to the snake_case column vocabulary field_permissions speaks, strip
        // restricted keys, then re-camel. A stripped firstName makes the row
        // fail its required check below — that is the intended fail-closed.
        const toSnake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
        const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
        const { body: allowedSnake, stripped } = await enforceFieldWrite(
          ctx, 'leads', Object.fromEntries(Object.entries(mappedRaw).map(([k, v]) => [toSnake(k), v])),
        );
        if (stripped.length > 0) {
          results.errors.push(`Row ${index + 2}: role restrictions dropped ${stripped.join(', ')}`);
        }
        const mapped: Record<string, string> = Object.fromEntries(
          Object.entries(allowedSnake).map(([k, v]) => [toCamel(k), v as string]),
        );

        const firstName = mapped.firstName?.trim();
        if (!firstName) {
          results.errors.push(`Row ${index + 2}: first_name is required`);
          results.skipped++;
          continue;
        }

        const email = mapped.email?.toLowerCase().trim() || null;
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          results.errors.push(`Row ${index + 2}: invalid email "${email}"`);
          results.skipped++;
          continue;
        }

        if (mapped.assignedTo && !(await isAssignable(mapped.assignedTo.trim()))) {
          results.errors.push(`Row ${index + 2}: assigned_to "${mapped.assignedTo}" is not an active member of this workspace`);
          results.skipped++;
          continue;
        }

        const leadStatus = VALID_STATUSES.includes(mapped.leadStatus ?? "") ? mapped.leadStatus : 'new';
        const lifecycle = VALID_LIFECYCLES.includes(mapped.lifecycleStage ?? "") ? mapped.lifecycleStage : 'lead';
        const authority = VALID_AUTHORITY.includes(mapped.authorityLevel ?? "") ? mapped.authorityLevel : 'unknown';
        const tags = mapped.tags ? mapped.tags.split(/[;|]/).map((t: string) => t.trim()).filter(Boolean) : [];
        const scoreVal = mapped.score ? Math.min(100, Math.max(0, parseInt(mapped.score) || 0)) : 0;
        const budgetVal = mapped.budget ? mapped.budget.toString() : null;
        // #2256: leads.value is money and is now CHECKed >= 0 at the DB level.
        // A negative CSV value (e.g. annual-revenue exported as -1000) is
        // dropped to NULL instead of aborting the whole import on a CHECK
        // violation; unparseable strings keep the pre-existing behaviour.
        const valueVal = (() => {
          if (!mapped.value) return null;
          const s = mapped.value.toString();
          const n = Number(s);
          return Number.isFinite(n) && n < 0 ? null : s;
        })();

        // ── Existing-lead handling: dedupe / update / skip ────────────────
        if (email) {
          const [existing] = await db
            .select({ id: leads.id, assignedTo: leads.assignedTo, createdBy: leads.createdBy })
            .from(leads)
            .where(and(
              eq(leads.tenantId, ctx.tenantId),
              eq(sql`lower(${leads.email})`, email),
              sql`${leads.deletedAt} IS NULL`,
            ))
            .limit(1);

          if (existing) {
            if (skipDuplicates && !updateExisting) {
              results.skipped++;
              continue;
            }
            if (updateExisting) {
              // finder4 #3: a match the caller could not PATCH is skipped.
              const denial = await importUpdateDenial(ctx, 'leads', existing);
              if (denial) {
                results.errors.push(`Row ${index + 2}: ${denial}`);
                results.skipped++;
                continue;
              }
              // finder4 #3: set only the columns this row fills. An absent,
              // empty or role-stripped field, or a present value that fails
              // validation, leaves the stored value alone; no defaults here.
              const has = (k: string) => mapped[k] !== undefined;
              const text = (k: string, max?: number) => (has(k) ? (max ? mapped[k]!.slice(0, max) : mapped[k]) : undefined);
              const scoreNum = has('score') ? parseInt(mapped.score!) : NaN;
              await db
                .update(leads)
                .set({
                  ...presentOnly({
                    firstName,
                    lastName: text('lastName'),
                    phone: text('phone'),
                    mobile: text('mobile'),
                    title: text('title'),
                    companyName: text('companyName'),
                    companySize: text('companySize'),
                    companyIndustry: text('companyIndustry'),
                    leadStatus: VALID_STATUSES.includes(mapped.leadStatus ?? '') ? mapped.leadStatus : undefined,
                    lifecycleStage: VALID_LIFECYCLES.includes(mapped.lifecycleStage ?? '') ? mapped.lifecycleStage : undefined,
                    score: Number.isFinite(scoreNum) ? Math.min(100, Math.max(0, scoreNum)) : undefined,
                    budget: budgetVal ?? undefined,
                    budgetCurrency: text('budgetCurrency'),
                    authorityLevel: VALID_AUTHORITY.includes(mapped.authorityLevel ?? '') ? mapped.authorityLevel : undefined,
                    needDescription: text('needDescription', 5000),
                    timeline: text('timeline'),
                    productId: text('productId'),
                    country: text('country'),
                    city: text('city'),
                    state: text('state'),
                    postalCode: text('postalCode'),
                    addressLine1: text('addressLine1'),
                    website: text('website'),
                    linkedinUrl: text('linkedinUrl'),
                    twitterHandle: text('twitterHandle'),
                    tags: tags.length > 0 ? tags : undefined,
                    internalNotes: text('internalNotes', 5000),
                    value: valueVal ?? undefined,
                  }),
                  updatedAt: new Date(),
                })
                .where(eq(leads.id, existing.id));
              results.updated++;
              continue;
            }
          }
        }

        // ── New-lead path: resolve-or-create contact + insert lead, atomic per row ─
        // #2343: extracted into a factory so a lead_oid collision against the
        // unique idx_leads_tenant_oid can re-run allocation instead of
        // surfacing as a failed row.
        const createLeadRowTx = () => db.transaction(async (tx) => {
          // #3080: the plan gate has to hold ACROSS the writes. The upfront
          // FOR UPDATE check commits before any row exists, so two concurrent
          // imports both passed it and neither maintained the counter. Lock
          // the tenant row here, per row, then enforce and bump
          // currentContacts inside this same transaction — a quota failure
          // rolls back the contact/lead it would have created.
          const [lockedTenant] = await tx
            .select({
              currentContacts: tenants.currentContacts,
              maxContacts: plans.maxContacts,
            })
            .from(tenants)
            .innerJoin(plans, eq(plans.id, tenants.planId))
            .where(eq(tenants.id, ctx.tenantId))
            .limit(1)
            .for('update');

          const resolve = await resolveOrCreateContactForLead(tx, ctx.tenantId, ctx.userId, {
            firstName,
            lastName: mapped.lastName || '',
            email,
            phone: mapped.phone || null,
            title: mapped.title || null,
            companyName: mapped.companyName || null,
            companyIndustry: mapped.companyIndustry || null,
            website: mapped.website || null,
            source: mapped.source || 'csv_import',
            score: scoreVal,
            tags,
            country: mapped.country || null,
            city: mapped.city || null,
            linkedinUrl: mapped.linkedinUrl || null,
            internalNotes: mapped.internalNotes?.slice(0, 5000) || null,
            assignedTo: mapped.assignedTo || null,
          });

          if (resolve.isNewContact) {
            if (lockedTenant && lockedTenant.maxContacts != null
              && (lockedTenant.currentContacts ?? 0) + 1 > lockedTenant.maxContacts) {
              throw new Error(`Plan contact limit reached (${lockedTenant.maxContacts} contacts) — row skipped`);
            }
            // #3409: the bump is gone from here. `resolveOrCreateContactForLead`
            // now owns the counter for every door that creates a contact through
            // it, and this caller kept paying after that moved would have added 2
            // for one contact. The ceiling read above stays — it is taken under
            // the FOR UPDATE lock, so it is still the pre-insert snapshot the +1
            // is priced against.
          }

          const leadOid = await generateLeadOid(tx, ctx.tenantId);

          const [inserted] = await tx.insert(leads).values({
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            assignedTo: mapped.assignedTo || null,
            firstName,
            lastName: mapped.lastName || '',
            email,
            phone: mapped.phone || null,
            mobile: mapped.mobile || null,
            title: mapped.title || null,
            companyId: resolve.companyId,
            companyName: mapped.companyName || null,
            companySize: mapped.companySize || null,
            companyIndustry: mapped.companyIndustry || null,
            source: mapped.source || 'csv_import',
            leadStatus,
            lifecycleStage: lifecycle,
            score: scoreVal,
            budget: budgetVal,
            budgetCurrency: mapped.budgetCurrency || 'USD',
            authorityLevel: authority,
            needDescription: mapped.needDescription?.slice(0, 5000) || null,
            timeline: mapped.timeline || null,
            country: mapped.country || null,
            state: mapped.state || null,
            city: mapped.city || null,
            addressLine1: mapped.addressLine1 || null,
            postalCode: mapped.postalCode || null,
            website: mapped.website || null,
            linkedinUrl: mapped.linkedinUrl || null,
            twitterHandle: mapped.twitterHandle || null,
            utmSource: mapped.utmSource || null,
            utmMedium: mapped.utmMedium || null,
            utmCampaign: mapped.utmCampaign || null,
            tags,
            internalNotes: mapped.internalNotes?.slice(0, 5000) || null,
            value: valueVal,
            contactId: resolve.contactId,
            leadOid,
            productId: mapped.productId || null,
          }).returning({ id: leads.id });

          if (!inserted) throw new Error('Insert returned no row');

          await tx.insert(leadActivities).values({
            tenantId: ctx.tenantId,
            leadId: inserted.id,
            performedBy: ctx.userId,
            activityType: 'created',
            description: 'Lead imported from CSV',
            activityData: { lead_oid: leadOid, contact_id: resolve.contactId, is_new_contact: resolve.isNewContact, source: 'csv_import' },
          });

          await tx.insert(activities).values({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            contactId: resolve.contactId,
            entityType: 'lead',
            entityId: inserted.id,
            eventType: 'lead_created',
            action: 'create',
            description: `Lead ${leadOid} imported from CSV${resolve.isNewContact ? ' (new contact)' : ' (linked to existing contact)'}`,
            metadata: { lead_oid: leadOid, source: 'csv_import' },
          });

          if (resolve.isNewContact) results.newContacts++;
          else results.mergedContacts++;
        });

        const MAX_IMPORT_ROW_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_IMPORT_ROW_RETRIES; attempt++) {
          try {
            await createLeadRowTx();
            break;
          } catch (rowTxErr) {
            if (isLeadOidCollision(rowTxErr) && attempt < MAX_IMPORT_ROW_RETRIES - 1) continue;
            throw rowTxErr;
          }
        }

        results.imported++;
 
 
      } catch (rowErr) {
        results.errors.push(`Row ${index + 2}: ${rowErr instanceof Error ? rowErr.message : String(rowErr)}`);
        results.skipped++;
      }
    }

    // Log activity
    await db.insert(activities).values({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      eventType: 'lead_created',
      description: `Imported ${results.imported} leads (${results.updated} updated, ${results.skipped} skipped)`,
      entityType: 'bulk_import',
      entityId: sql`gen_random_uuid()`,
      action: 'import_completed',
    });

    // Audit log
    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'leads.imported',
      entityType: 'lead',
      newData: { imported: results.imported, updated: results.updated, skipped: results.skipped, errors: results.errors.length },
    });

    return NextResponse.json({ ok: true, results });
 
 
  } catch (err) {
    await logError({ error: err, context: 'tenant/leads/import POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
