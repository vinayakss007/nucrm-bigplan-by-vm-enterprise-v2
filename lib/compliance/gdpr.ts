/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * GDPR Compliance Module
 * 
 * Provides functions for:
 * - Exporting all tenant/user data as structured JSON
 * - Right-to-deletion (anonymize PII and mark records as purged)
 */

import { db } from '@/drizzle/db';
import { sql } from 'drizzle-orm';
import { runParallelReads } from '@/lib/db/request-connection';
import { logError } from '@/lib/errors-server';

type GDPRDataCategory = Record<string, unknown>[];

export interface GDPRExportData {
  tenantId: string;
  exportedAt: string;
  categories: {
    contacts: GDPRDataCategory;
    companies: GDPRDataCategory;
    deals: GDPRDataCategory;
    tasks: GDPRDataCategory;
    activities: GDPRDataCategory;
    emails: GDPRDataCategory;
    notes: GDPRDataCategory;
    files: GDPRDataCategory;
  };
  metadata: {
    totalRecords: number;
    dataCategories: string[];
    // Categories whose queries failed. Never silently return [] for a
    // failed category — an incomplete "complete" export violates Article 15.
    failedCategories: string[];
  };
}

export interface GDPRDeletionResult {
  tenantId: string;
  processedAt: string;
  anonymizedRecords: number;
  categories: Record<string, number>;
  /** Steps whose UPDATE failed. Non-empty means the erasure is incomplete. */
  failedSteps: string[];
}

/**
 * What the export reads, per category. Column names are checked against
 * drizzle/schema in tests/unit/gdpr-erasure-export-audit.test.ts: six of the
 * eight categories used to name columns that do not exist (`size`, `value`,
 * `type`, `metadata`, `filename`), so each query threw and the category came
 * back empty. Trashed rows are included: Article 15 covers every record held,
 * and the trash is restorable.
 */
export const EXPORT_PLAN: Record<keyof GDPRExportData['categories'], { table: string; columns: readonly string[] }> = {
  contacts: {
    table: 'contacts',
    columns: ['id', 'first_name', 'last_name', 'email', 'secondary_email', 'phone', 'mobile_phone', 'work_phone', 'job_title', 'department', 'address', 'address_line1', 'address_line2', 'city', 'state', 'country', 'postal_code', 'timezone', 'birthday', 'gender', 'linkedin_url', 'twitter_url', 'facebook_url', 'instagram_url', 'website', 'company_id', 'lead_source', 'lifecycle_stage', 'do_not_contact', 'unsubscribed', 'notes', 'tags', 'custom_fields', 'metadata', 'created_at', 'deleted_at'],
  },
  companies: {
    table: 'companies',
    columns: ['id', 'name', 'domain', 'industry', 'company_size', 'website', 'phone', 'address', 'city', 'state', 'country', 'postal_code', 'custom_fields', 'metadata', 'created_at', 'deleted_at'],
  },
  deals: {
    table: 'deals',
    columns: ['id', 'title', 'amount', 'stage_id', 'contact_id', 'company_id', 'close_date', 'custom_fields', 'metadata', 'created_at', 'deleted_at'],
  },
  tasks: {
    table: 'tasks',
    columns: ['id', 'title', 'description', 'status', 'due_date', 'assigned_to', 'contact_id', 'metadata', 'created_at', 'deleted_at'],
  },
  activities: {
    table: 'activities',
    columns: ['id', 'event_type', 'action', 'description', 'entity_type', 'entity_id', 'contact_id', 'metadata', 'created_at', 'deleted_at'],
  },
  emails: {
    table: 'email_log',
    columns: ['id', 'subject', 'to_email', 'from_email', 'status', 'contact_id', 'sent_at', 'created_at', 'deleted_at'],
  },
  notes: {
    table: 'notes',
    columns: ['id', 'content', 'entity_type', 'entity_id', 'created_at', 'deleted_at'],
  },
  files: {
    table: 'file_uploads',
    columns: ['id', 'file_name', 'mime_type', 'file_size', 'entity_type', 'entity_id', 'created_at', 'deleted_at'],
  },
};

/**
 * Export all tenant data for GDPR data portability (Article 20).
 * Assembles contacts, companies, deals, tasks, activities, emails, notes, and files
 * into a structured JSON package.
 */
export async function exportTenantData(tenantId: string): Promise<GDPRExportData> {
  const categories: GDPRExportData['categories'] = {
    contacts: [],
    companies: [],
    deals: [],
    tasks: [],
    activities: [],
    emails: [],
    notes: [],
    files: [],
  };

  // Export all categories in parallel (was 8 sequential queries). #4055:
  // thunks on worker clients — under the pinned request connection a bare
  // Promise.all serialized all 8 reads on one client.
  const queries = (Object.keys(EXPORT_PLAN) as Array<keyof typeof EXPORT_PLAN>).map(key => {
    const { table, columns } = EXPORT_PLAN[key];
    const cols = sql.join(columns.map(c => sql.identifier(c)), sql`, `);
    return { key, sql: sql`SELECT ${cols} FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}` };
  });

  const results = await runParallelReads(
    queries.map(q => () =>
      db.execute(q.sql)
        .then(r => ({ key: q.key, rows: r.rows, failed: false as boolean }))
        .catch(() => ({ key: q.key, rows: [], failed: true as boolean }))
    )
  );

  const failedCategories: string[] = [];
  for (const { key, rows, failed } of results) {
    if (failed) failedCategories.push(key);
    categories[key] = rows as GDPRDataCategory;
  }

  const totalRecords = Object.values(categories).reduce((sum, arr) => sum + arr.length, 0);

  return {
    tenantId,
    exportedAt: new Date().toISOString(),
    categories,
    metadata: {
      totalRecords,
      dataCategories: (Object.keys(categories) as Array<keyof typeof categories>).filter(k => categories[k].length > 0),
      failedCategories,
    },
  };
}

/**
 * Right to Deletion (GDPR Article 17) — the redaction plan.
 *
 * One entry per table that holds personal data about the workspace's contacts
 * and leads. `set` maps a column (SQL name) to a constant SQL expression; none
 * of them interpolate input. Column names are checked against drizzle/schema in
 * tests/unit/gdpr-erasure-export-audit.test.ts, so a renamed column fails CI
 * instead of making the step throw at erasure time (the bug this replaced:
 * notes/email_log had no `metadata` and activities no `title`, so three of five
 * steps always failed and the request was still logged "completed").
 *
 * Every step covers trashed rows too: a soft-deleted contact keeps its PII and
 * can be restored from the trash, so `deleted_at IS NULL` would leave it behind.
 * Rows that are not yet trashed are trashed (`softDelete`); already-trashed rows
 * keep their original `deleted_at`.
 *
 * Deliberately not here: deals, tasks, invoices, quotes and payments (business
 * and financial records, Article 17(3)(b) retention), and stored file objects
 * (S3 deletion is a separate job).
 */
export interface ErasureStep {
  /** Name reported in `categories` / `failedSteps`. */
  step: string;
  table: string;
  set: Record<string, string>;
  /** Table has `deleted_at`: trash rows that are still live. */
  softDelete: boolean;
}

const REDACTED = `'REDACTED'`;
const REDACTED_TEXT = `'[REDACTED - GDPR]'`;
const PURGED_JSON = `'{"gdpr_purged": true}'::jsonb`;
const EMPTY_JSON = `'{}'::jsonb`;

export const ERASURE_STEPS: readonly ErasureStep[] = [
  {
    step: 'contacts',
    table: 'contacts',
    softDelete: true,
    set: {
      first_name: REDACTED,
      last_name: REDACTED,
      email: `CONCAT('redacted_', id, '@deleted.local')`,
      secondary_email: 'NULL',
      phone: 'NULL',
      mobile_phone: 'NULL',
      work_phone: 'NULL',
      job_title: 'NULL',
      department: 'NULL',
      address: 'NULL',
      address_line1: 'NULL',
      address_line2: 'NULL',
      city: 'NULL',
      state: 'NULL',
      country: 'NULL',
      postal_code: 'NULL',
      timezone: 'NULL',
      birthday: 'NULL',
      gender: 'NULL',
      avatar_url: 'NULL',
      linkedin_url: 'NULL',
      twitter_url: 'NULL',
      facebook_url: 'NULL',
      instagram_url: 'NULL',
      website: 'NULL',
      owner_notes: 'NULL',
      notes: 'NULL',
      tags: `'{}'::text[]`,
      custom_fields: EMPTY_JSON,
      metadata: PURGED_JSON,
    },
  },
  {
    step: 'contact_emails',
    table: 'contact_emails',
    softDelete: true,
    set: { email: `CONCAT('redacted_', id, '@deleted.local')`, phone: 'NULL' },
  },
  {
    step: 'companies',
    table: 'companies',
    softDelete: true,
    set: {
      name: REDACTED,
      domain: 'NULL',
      website: 'NULL',
      phone: 'NULL',
      address: 'NULL',
      address_line1: 'NULL',
      city: 'NULL',
      state: 'NULL',
      postal_code: 'NULL',
      headquarters: 'NULL',
      description: 'NULL',
      logo_url: 'NULL',
      linkedin_url: 'NULL',
      twitter_url: 'NULL',
      facebook_url: 'NULL',
      notes: 'NULL',
      tags: `'{}'::text[]`,
      custom_fields: EMPTY_JSON,
      metadata: PURGED_JSON,
    },
  },
  {
    step: 'leads',
    table: 'leads',
    softDelete: true,
    set: {
      first_name: REDACTED,
      last_name: REDACTED,
      full_name: REDACTED,
      email: 'NULL',
      phone: 'NULL',
      mobile: 'NULL',
      company_name: 'NULL',
      title: 'NULL',
      website: 'NULL',
      address: 'NULL',
      address_line1: 'NULL',
      city: 'NULL',
      state: 'NULL',
      postal_code: 'NULL',
      linkedin_url: 'NULL',
      twitter_handle: 'NULL',
      need_description: 'NULL',
      internal_notes: 'NULL',
      notes: 'NULL',
      tags: `'{}'::text[]`,
      custom_fields: EMPTY_JSON,
      metadata: PURGED_JSON,
    },
  },
  {
    step: 'lead_activities',
    table: 'lead_activities',
    softDelete: true,
    set: { description: 'NULL', subject: 'NULL', body: 'NULL', activity_data: EMPTY_JSON, metadata: PURGED_JSON },
  },
  { step: 'notes', table: 'notes', softDelete: true, set: { content: REDACTED_TEXT } },
  {
    step: 'activities',
    table: 'activities',
    softDelete: true,
    set: { description: REDACTED_TEXT, metadata: PURGED_JSON },
  },
  {
    step: 'emails',
    table: 'email_log',
    softDelete: true,
    set: { subject: `'[REDACTED]'`, body: 'NULL', to_email: `'redacted@deleted.local'`, error_message: 'NULL' },
  },
  { step: 'email_threads', table: 'email_threads', softDelete: true, set: { subject: 'NULL' } },
  {
    step: 'sms_messages',
    table: 'sms_messages',
    softDelete: true,
    set: { to: REDACTED, from: REDACTED, body: REDACTED_TEXT },
  },
  {
    step: 'whatsapp_conversations',
    table: 'whatsapp_conversations',
    softDelete: true,
    set: { whatsapp_from: REDACTED, whatsapp_to: REDACTED, ai_last_response: 'NULL', metadata: PURGED_JSON },
  },
  {
    step: 'whatsapp_messages',
    table: 'whatsapp_messages',
    softDelete: true,
    set: { content: REDACTED_TEXT, metadata: PURGED_JSON },
  },
  {
    step: 'call_logs',
    table: 'call_logs',
    softDelete: true,
    set: { notes: 'NULL', phone_number: 'NULL', recorded_url: 'NULL', metadata: PURGED_JSON },
  },
  {
    step: 'call_notes',
    table: 'call_notes',
    softDelete: true,
    set: { summary: 'NULL', notes: 'NULL', action_items: 'NULL' },
  },
  {
    step: 'meetings',
    table: 'meetings',
    softDelete: true,
    set: { title: REDACTED, description: 'NULL', location: 'NULL', meeting_url: 'NULL' },
  },
  {
    step: 'bookings',
    table: 'bookings',
    softDelete: true,
    set: { guest_name: REDACTED, guest_email: `'redacted@deleted.local'`, guest_phone: 'NULL', notes: 'NULL' },
  },
  {
    step: 'support_tickets',
    table: 'support_tickets',
    softDelete: true,
    set: { subject: REDACTED, body: REDACTED_TEXT, metadata: PURGED_JSON },
  },
  {
    step: 'ticket_replies',
    table: 'ticket_replies',
    softDelete: false,
    set: { body: REDACTED_TEXT, metadata: PURGED_JSON },
  },
  {
    step: 'form_submissions',
    table: 'form_submissions',
    softDelete: true,
    set: { data: PURGED_JSON, submitted_by: 'NULL', source_url: 'NULL' },
  },
];

function buildErasureStatement(step: ErasureStep, tenantId: string) {
  const assignments = Object.entries(step.set).map(
    // The value is one of the constant expressions above, never input.
    ([col, expr]) => sql`${sql.identifier(col)} = ${sql.raw(expr)}`,
  );
  if (step.softDelete) assignments.push(sql`deleted_at = COALESCE(deleted_at, NOW())`);
  return sql`UPDATE ${sql.identifier(step.table)} SET ${sql.join(assignments, sql`, `)} WHERE tenant_id = ${tenantId}`;
}

/**
 * Anonymizes PII in every table of ERASURE_STEPS and trashes the rows. Records
 * are not physically deleted, to keep referential integrity and the audit trail.
 *
 * Each step is its own statement, so one failing table does not leave the others
 * un-erased, and re-running the erasure is idempotent. A failing step is reported
 * in `failedSteps`; the caller must then record the request as failed, never
 * completed.
 */
export async function anonymizeTenantData(tenantId: string): Promise<GDPRDeletionResult> {
  const categoryCounts: Record<string, number> = {};
  const failedSteps: string[] = [];
  let totalAnonymized = 0;

  for (const step of ERASURE_STEPS) {
    try {
      const result = await db.execute(buildErasureStatement(step, tenantId));
      const count = Number(result.rowCount) || 0;
      categoryCounts[step.step] = count;
      totalAnonymized += count;
    } catch (e) {
      failedSteps.push(step.step);
      void logError({ error: e, context: `gdpr erasure step ${step.step}` });
    }
  }

  return {
    tenantId,
    processedAt: new Date().toISOString(),
    anonymizedRecords: totalAnonymized,
    categories: categoryCounts,
    failedSteps,
  };
}
