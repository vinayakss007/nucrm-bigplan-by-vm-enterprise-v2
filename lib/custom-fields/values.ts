/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Custom-field VALUES on a record (GET ?action=values, POST ?action=set-value /
 * set-bulk on /api/tenant/custom-fields).
 *
 * Two defects found by the 2026-12-31 multi-user simulation and fixed here:
 *  - Storage split. The record APIs (contacts/companies/leads POST+PATCH), the
 *    bulk editors and the GIN indexes all use the record's `custom_fields`
 *    column, but this API read and wrote `metadata`, so a value set one way was
 *    invisible the other way. Values now live in `custom_fields`; `metadata` is
 *    only read for calculated (formula) fields, which lib/formula/sync.ts writes
 *    there. Production had no definition-keyed values in `metadata` to move.
 *  - No authorization. These actions ran before the route's settings.manage
 *    check and checked nothing themselves, so any member, a viewer included,
 *    could read or overwrite custom values on every record in the workspace.
 *    They now need `<entity>.view` / `<entity>.edit`, and without `view_all`
 *    the record must be the caller's own (assigned or created) or shared with
 *    a record grant, the same rule as the record's own detail route.
 */
import { NextResponse } from 'next/server';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { customFieldDefs, contacts, companies, deals, leads, tasks } from '@/drizzle/schema';
import { requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { withTenantContext } from '@/lib/db/rls';
import { ownedRecordVisibility, type OwnedEntity } from '@/lib/api/record-access';
import { apiFail } from '@/lib/api/api-envelope';

export const VALUE_ENTITY_TYPES = ['contact', 'company', 'deal', 'lead', 'task'] as const;
export type ValueEntityType = typeof VALUE_ENTITY_TYPES[number];

const TABLES = { contact: contacts, company: companies, deal: deals, lead: leads, task: tasks } as const;
const PLURAL: Record<ValueEntityType, OwnedEntity> = { contact: 'contacts', company: 'companies', deal: 'deals', lead: 'leads', task: 'tasks' };
// Literal ids, so the permission vocabulary screen (#3402) sees each check.
const PERMS: Record<ValueEntityType, { read: string; write: string }> = {
  contact: { read: 'contacts.view', write: 'contacts.edit' },
  company: { read: 'companies.view', write: 'companies.edit' },
  deal: { read: 'deals.view', write: 'deals.edit' },
  lead: { read: 'leads.view', write: 'leads.edit' },
  task: { read: 'tasks.view', write: 'tasks.edit' },
};

export function isValueEntityType(t: unknown): t is ValueEntityType {
  // Allowlist membership, not a bare map lookup: `TABLES['constructor']`
  // resolves off Object.prototype and would then be interpolated as a table.
  return typeof t === 'string' && (VALUE_ENTITY_TYPES as readonly string[]).includes(t);
}

export function sanitizeFieldKey(key: string): string {
  return key.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
}

type Row = { id: string; custom_fields: Record<string, unknown> | null; metadata: Record<string, unknown> | null; assigned_to: string | null; created_by: string | null };

/** Check the caller may read (or write) this live record of the tenant, then load its values. */
async function loadAuthorized(ctx: AuthContext, entityType: ValueEntityType, entityId: string, level: 'read' | 'write'): Promise<Row | NextResponse> {
  const permErr = requirePerm(ctx, PERMS[entityType][level]);
  if (permErr) return permErr;
  const notFound = NextResponse.json(apiFail('NOT_FOUND', 'Entity not found'), { status: 404 });
  // Own record, view_all, or a record grant at this level; same rule as the record's routes.
  if ((await ownedRecordVisibility(ctx, PLURAL[entityType], TABLES[entityType], entityId, level)) !== 'ok') return notFound;
  const table = TABLES[entityType];
  // A deleted record has no readable or writable values (#2385).
  const res = await withTenantContext(ctx.tenantId, ctx.userId, (tx) => tx.execute(
    sql`SELECT id, custom_fields, metadata, assigned_to, created_by FROM ${table} WHERE id = ${entityId} AND tenant_id = ${ctx.tenantId} AND deleted_at IS NULL`,
  ));
  const row = (res as { rows: unknown[] }).rows[0] as Row | undefined;
  return row ?? notFound;
}

export async function readCustomFieldValues(ctx: AuthContext, entityType: ValueEntityType, entityId: string): Promise<NextResponse> {
  const row = await loadAuthorized(ctx, entityType, entityId, 'read');
  if (row instanceof NextResponse) return row;
  const defs = await withTenantContext(ctx.tenantId, ctx.userId, (tx) => tx.query.customFieldDefs.findMany({
    limit: 200,
    where: and(eq(customFieldDefs.tenantId, ctx.tenantId), eq(customFieldDefs.entityType, entityType), isNull(customFieldDefs.deletedAt)),
    orderBy: [asc(customFieldDefs.displayOrder)],
  }));
  const values = row.custom_fields ?? {};
  const derived = row.metadata ?? {};
  const fields: Record<string, { label: string; type: string; options?: unknown; value: unknown; calculated?: boolean }> = {};
  for (const def of defs) {
    fields[def.fieldKey] = {
      label: def.fieldLabel,
      type: def.fieldType,
      options: def.fieldOptions,
      value: (def.isCalculated ? derived[def.fieldKey] : values[def.fieldKey]) ?? null,
      ...(def.isCalculated ? { calculated: true } : {}),
    };
  }
  // Values whose definition was removed stay visible (and editable) rather than vanishing.
  for (const [key, value] of Object.entries(values)) {
    if (!fields[key]) fields[key] = { label: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), type: typeof value, value };
  }
  return NextResponse.json({ entityId, entityType, fields });
}

/** Merge `fields` into the record's custom_fields (only the given keys change). */
export async function writeCustomFieldValues(ctx: AuthContext, entityType: ValueEntityType, entityId: string, fields: Record<string, unknown>): Promise<NextResponse> {
  const row = await loadAuthorized(ctx, entityType, entityId, 'write');
  if (row instanceof NextResponse) return row;
  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(fields)) {
    const safeKey = sanitizeFieldKey(key);
    if (safeKey) sanitized[safeKey] = val;
  }
  if (Object.keys(sanitized).length === 0) {
    return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid fieldKey'), { status: 400 });
  }
  // #3078: merge only the new keys in SQL, so a concurrent write is not lost.
  // The predicate repeats tenant + lifecycle scoping (#2385).
  await withTenantContext(ctx.tenantId, ctx.userId, (tx) => tx.execute(
    sql`UPDATE ${TABLES[entityType]} SET custom_fields = COALESCE(custom_fields, '{}'::jsonb) || ${sanitized}::jsonb, updated_at = now() WHERE id = ${entityId} AND tenant_id = ${ctx.tenantId} AND deleted_at IS NULL`,
  ));
  return NextResponse.json({ message: `${Object.keys(sanitized).length} custom field(s) set on ${entityType}`, entityType, entityId, fields: sanitized });
}
