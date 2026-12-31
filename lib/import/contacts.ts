/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Shared contact-import logic (#H1).
 *
 * Extracted from app/api/tenant/contacts/import/route.ts so that BOTH the
 * synchronous import endpoint AND the async `contact-import` queue worker
 * (worker.ts) run the exact same, tenant-scoped, plan-limit-aware import path.
 * Previously the async enqueue path (enqueueContactImport) had NO consumer, so
 * queued imports were silently dropped.
 *
 * This module contains only pure/DB logic — no HTTP, no auth — so it is safe to
 * call from a background worker where there is no request context.
 */

import { withTenantDb } from '@/lib/db';
import { contacts, companies, tenants, plans, activities } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { presentOnly, ownerOnlyUpdateDenial, assigneeChecker, type OwnedRow } from '@/lib/import/update-existing';

export interface ContactImportOptions {
  skipDuplicates?: boolean;
  updateExisting?: boolean;
  /**
   * #2618 — optional per-row write gate (role field_permissions). Called with
   * the mapped camelCase row after CONTACT_COLUMN_MAP; must return the row
   * minus any restricted keys. Supplied by the route, which owns AuthContext —
   * this lib stays ctx-free.
   */
  fieldGate?: (
    mapped: Record<string, unknown>,
  ) => Promise<{ kept: Record<string, unknown>; dropped: string[] }>;
  /**
   * finder4 #3 — may this caller update the matched contact? Returns null to
   * allow, else the reason the row is skipped. The route supplies the PATCH
   * rule (contacts.edit + owner / view_all / write grant). Without it (the
   * queue worker has no AuthContext) only the importing user's own contacts
   * are updated.
   */
  updateGate?: (row: OwnedRow) => Promise<string | null>;
}

export interface ContactImportResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}

/** Maximum CSV rows accepted per import (mirrors the sync route's guard). */
export const MAX_IMPORT_ROWS = 50_000;

// ── CSV parsing ──────────────────────────────────────────────────────────────

export function parseContactsCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(',').map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'));
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, values[i]?.trim() ?? '']));
  });
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else inQuotes = !inQuotes;
    } else if (line[i] === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else current += line[i];
  }
  result.push(current);
  return result;
}

export const CONTACT_COLUMN_MAP: Record<string, string> = {
  // Names
  first_name: 'firstName', firstname: 'firstName', 'first name': 'firstName',
  last_name: 'lastName', lastname: 'lastName', 'last name': 'lastName', surname: 'lastName',
  full_name: 'fullName', fullname: 'fullName', name: 'fullName',
  // Contact
  email: 'email', email_address: 'email', emailaddress: 'email',
  phone: 'phone', phone_number: 'phone', mobile: 'phone', telephone: 'phone', fax: 'phone',
  // Company
  company: 'companyId', company_name: 'companyId', organization: 'companyId', org: 'companyId',
  job_title: 'jobTitle', title: 'jobTitle', position: 'jobTitle', role: 'jobTitle',
  // Address
  address: 'address', street: 'address', street_address: 'address',
  city: 'city', state: 'state', province: 'state', region: 'state',
  country: 'country', postal_code: 'postalCode', zipcode: 'postalCode', zip: 'postalCode',
  // Web/Social
  website: 'website', url: 'website', linkedin: 'linkedinUrl', linkedin_url: 'linkedinUrl',
  twitter: 'twitterUrl', twitter_url: 'twitterUrl', facebook: 'facebookUrl', facebook_url: 'facebookUrl',
  // Lead info
  lead_source: 'leadSource', source: 'leadSource',
  lead_status: 'leadStatus', status: 'leadStatus',
  score: 'score', rating: 'score',
  // Other
  notes: 'notes', note: 'notes', description: 'notes', comments: 'notes',
  tags: 'tags', tag: 'tags',
  lifecycle_stage: 'lifecycleStage', stage: 'lifecycleStage',
  assigned_to: 'assignedTo', owner: 'assignedTo',
  industry: 'industry', department: 'department',
  annual_revenue: 'annualRevenue', revenue: 'annualRevenue',
  number_of_employees: 'numberOfEmployees', employees: 'numberOfEmployees',
};

const VALID_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted', 'lost'];

// ── Import execution ─────────────────────────────────────────────────────────

/**
 * Import parsed CSV rows into contacts for a tenant, inside a single
 * transaction. Enforces the tenant's plan contact limit, de-dupes by email,
 * updates the tenant counter, and writes an activity row. Returns per-row
 * results. Throws on plan-limit violation (rolls back).
 */
export async function processContactImport(
  tenantId: string,
  userId: string,
  rows: Record<string, string>[],
  options: ContactImportOptions = {}
): Promise<ContactImportResult> {
  const skipDuplicates = options.skipDuplicates ?? true;
  const updateExisting = options.updateExisting ?? false;

  const results: ContactImportResult = { imported: 0, updated: 0, skipped: 0, errors: [] };
  const BATCH_SIZE = 500;
  const MAX_COMPANY_CACHE = 5000;
  const companyCache: Record<string, string> = {};
  const updateGate = options.updateGate ?? ownerOnlyUpdateDenial(userId);

  // #3405: the whole import runs on one branded client. withTenantDb opens
  // the transaction and sets the tenant GUC before the first statement.
  await withTenantDb(tenantId, userId, async (tx) => {
    // Plan limits check (lock the tenant row for update)
    const [tenantWithPlan] = await tx
      .select({ currentContacts: tenants.currentContacts, maxContacts: plans.maxContacts })
      .from(tenants)
      .innerJoin(plans, eq(plans.id, tenants.planId))
      .where(eq(tenants.id, tenantId))
      .for('update');

    if (
      tenantWithPlan &&
      tenantWithPlan.maxContacts != null &&
      (tenantWithPlan.currentContacts ?? 0) + rows.length > tenantWithPlan.maxContacts
    ) {
      throw new Error(`Import would exceed plan limit of ${tenantWithPlan.maxContacts} contacts.`);
    }

    const getOrCreateCompany = async (name: string): Promise<string | null> => {
      if (!name?.trim()) return null;
      const key = name.toLowerCase().trim();
      if (companyCache[key]) return companyCache[key];

      const cacheKeys = Object.keys(companyCache);
      if (cacheKeys.length >= MAX_COMPANY_CACHE && cacheKeys[0]) {
        delete companyCache[cacheKeys[0]];
      }

      const [co] = await tx
        .select({ id: companies.id })
        .from(companies)
        .where(and(eq(companies.tenantId, tenantId), eq(sql`lower(${companies.name})`, key), sql`${companies.deletedAt} IS NULL`))
        .limit(1);

      if (co) {
        companyCache[key] = co.id;
        return co.id;
      }

      const [newCo] = await tx
        .insert(companies)
        .values({ tenantId, name: name.trim(), createdBy: userId })
        .returning({ id: companies.id });

      if (!newCo) return null;
      companyCache[key] = newCo.id;
      return newCo.id;
    };

    // finder4 #3: `assigned_to` must name an active member of this workspace.
    const isAssignable = assigneeChecker(tx, tenantId);

    type ContactInsertRow = Pick<typeof contacts.$inferInsert, 'firstName' | 'tenantId'>
      & Partial<typeof contacts.$inferInsert>;
    const insertBuffer: ContactInsertRow[] = [];

    for (const [index, row] of rows.entries()) {
      try {
        const mapped0: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(row)) {
          const dbCol = CONTACT_COLUMN_MAP[key.toLowerCase().trim()];
          if (dbCol && val) mapped0[dbCol] = val;
        }
        let mapped = mapped0;
        if (options.fieldGate) {
          const gate = await options.fieldGate(mapped0);
          mapped = gate.kept;
          if (gate.dropped.length > 0) {
            results.errors.push(`Row ${index + 2}: role restrictions dropped ${gate.dropped.join(', ')}`);
          }
        }
        // CSV cells are strings; mapped values arrive as unknown.
        const s = (v: unknown): string => (typeof v === 'string' ? v : String(v ?? ''));

        if (!mapped.firstName) {
          results.errors.push(`Row ${index + 2}: first_name is required`);
          results.skipped++;
          continue;
        }

        const email = s(mapped.email);
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          results.errors.push(`Row ${index + 2}: invalid email "${email}"`);
          results.skipped++;
          continue;
        }

        const assignee = mapped.assignedTo ? s(mapped.assignedTo).trim() : '';
        if (assignee && !(await isAssignable(assignee))) {
          results.errors.push(`Row ${index + 2}: assigned_to "${assignee}" is not an active member of this workspace`);
          results.skipped++;
          continue;
        }

        const companyId = await getOrCreateCompany(s(mapped.companyId) || '');
        const leadStatus = VALID_STATUSES.includes(s(mapped.leadStatus)) ? s(mapped.leadStatus) : 'new';
        const tags = mapped.tags ? s(mapped.tags).split(/[;|]/).map((t: string) => t.trim()).filter(Boolean) : [];
        const score = mapped.score ? parseInt(s(mapped.score)) : 0;

        if (email) {
          // Case-insensitive, matching idx_contacts_email_lower (finder4 #3):
          // a contact stored as "Ann@X.com" is updated, not duplicated.
          const [existing] = await tx
            .select({ id: contacts.id, assignedTo: contacts.assignedTo, createdBy: contacts.createdBy })
            .from(contacts)
            .where(and(eq(contacts.tenantId, tenantId), eq(sql`lower(${contacts.email})`, email.toLowerCase().trim()), sql`${contacts.deletedAt} IS NULL`))
            .limit(1);

          if (existing) {
            if (skipDuplicates && !updateExisting) {
              results.skipped++;
              continue;
            }
            if (updateExisting) {
              const denial = await updateGate(existing);
              if (denial) {
                results.errors.push(`Row ${index + 2}: ${denial}`);
                results.skipped++;
                continue;
              }
              // finder4 #3: set only the columns this row fills. The mapper
              // drops empty cells and the field gate drops restricted keys, so
              // an absent key means "leave unchanged", never NULL or a default.
              // A present value that fails validation is also left unchanged.
              const text = (k: string, max?: number) =>
                (mapped[k] !== undefined ? (max ? s(mapped[k]).slice(0, max) : s(mapped[k])) : undefined);
              const scoreNum = mapped.score !== undefined ? parseInt(s(mapped.score)) : NaN;
              await tx
                .update(contacts)
                .set({
                  ...presentOnly({
                    firstName: s(mapped.firstName),
                    lastName: text('lastName'),
                    phone: text('phone'),
                    companyId: companyId ?? undefined,
                    leadStatus: VALID_STATUSES.includes(s(mapped.leadStatus)) ? s(mapped.leadStatus) : undefined,
                    leadSource: text('leadSource'),
                    notes: text('notes', 5000),
                    city: text('city'),
                    country: text('country'),
                    state: text('state'),
                    address: text('address'),
                    postalCode: text('postalCode'),
                    website: text('website'),
                    linkedinUrl: text('linkedinUrl'),
                    twitterUrl: text('twitterUrl'),
                    tags: tags.length > 0 ? tags : undefined,
                    jobTitle: text('jobTitle'),
                    score: Number.isFinite(scoreNum) ? scoreNum : undefined,
                    lifecycleStage: text('lifecycleStage'),
                  }),
                  updatedAt: new Date(),
                })
                .where(eq(contacts.id, existing.id));
              results.updated++;
              continue;
            }
          }
        }

        insertBuffer.push({
          tenantId,
          createdBy: userId,
          assignedTo: assignee || userId,
          firstName: s(mapped.firstName),
          lastName: s(mapped.lastName) || '',
          email: email ? email.toLowerCase().trim() : null,
          phone: s(mapped.phone) || null,
          companyId,
          leadStatus,
          leadSource: s(mapped.leadSource) || null,
          notes: s(mapped.notes).slice(0, 5000) || null,
          city: s(mapped.city) || null,
          country: s(mapped.country) || null,
          state: s(mapped.state) || null,
          address: s(mapped.address) || null,
          postalCode: s(mapped.postalCode) || null,
          website: s(mapped.website) || null,
          linkedinUrl: s(mapped.linkedinUrl) || null,
          twitterUrl: s(mapped.twitterUrl) || null,
          tags,
          jobTitle: s(mapped.jobTitle) || null,
          score,
          lifecycleStage: s(mapped.lifecycleStage) || null,
        });

        if (insertBuffer.length >= BATCH_SIZE) {
          await tx.insert(contacts).values(insertBuffer);
          results.imported += insertBuffer.length;
          insertBuffer.length = 0;
        }
      } catch (rowErr) {
        results.errors.push(`Row ${index + 2}: ${rowErr instanceof Error ? rowErr.message : String(rowErr)}`);
        results.skipped++;
      }
    }

    if (insertBuffer.length > 0) {
      await tx.insert(contacts).values(insertBuffer);
      results.imported += insertBuffer.length;
    }

    // Update contact counter
    if (results.imported > 0) {
      await tx
        .update(tenants)
        .set({ currentContacts: sql`COALESCE(${tenants.currentContacts}, 0) + ${results.imported}`, updatedAt: new Date() })
        .where(eq(tenants.id, tenantId));
    }

    // Log activity
    await tx.insert(activities).values({
      tenantId,
      userId,
      eventType: 'contact_created',
      description: `Imported ${results.imported} contacts (${results.updated} updated, ${results.skipped} skipped)`,
      entityType: 'bulk_import',
      entityId: sql`gen_random_uuid()`,
      action: 'import_completed',
    });
  });

  return results;
}
