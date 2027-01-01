/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, companies, deals, leads, tasks, activities } from '@/drizzle/schema';
import { type SQL, eq, and, isNull, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { tenantExportBodySchema } from '@/lib/api/schemas/api-b-1';
import { escapeCSV } from '@/lib/export';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { ownerScope } from '@/lib/api/owner-scope';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { activityOwnerScope } from '@/lib/reports/activity-scope';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withTenantDb } from '@/lib/db';
import { dataTransferRowLimit, dataTransferLimitMessage } from '@/lib/import/limits';
import { apiFail } from '@/lib/api/api-envelope';
import { withoutPinnedConnection } from '@/lib/db/request-connection';
import type { DbClient } from '@/drizzle/db';

/**
 * Structural view of the per-entity select builders: enough for the two
 * ordered/limited reads below without a common generic select type.
 */
type ExportQuery = {
  orderBy: (by: SQL) => {
    limit: (n: number) => PromiseLike<Record<string, unknown>[]> & {
      offset: (n: number) => PromiseLike<Record<string, unknown>[]>;
    };
  };
};

/**
 * GET /api/tenant/export
 * Not supported: this endpoint is intentionally POST-only (CSRF + mutating
 * rate-limit gated). Returns 405 with an `Allow: POST` header and a clear
 * message so clients and load-test tooling get a standard-correct response
 * instead of a bare 405.
 */
export const GET = withApiRoute(async () => {
  return NextResponse.json(
    { error: 'Method Not Allowed. Use POST /api/tenant/export with a JSON body { entity, format }.' },
    { status: 405, headers: { Allow: 'POST' } },
  );
});

/**
 * POST /api/tenant/export
 * Exports tenant data as JSON or CSV format.
 *
 * Body: { entity: 'contacts'|'companies'|'deals'|'leads'|'tasks'|'activities', format?: 'json'|'csv' }
 * Returns the data immediately for small datasets.
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await rateLimitMutating(request, 'export', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;

    const parsed = validateBody(tenantExportBodySchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { entity, format } = parsed.data;

    // #1987: build the query instead of eagerly loading up to 10k rows into
    // memory for the JSON path; the CSV path still materializes (it streams
    // row-by-row into the response but reads in one round-trip).
    // A builder, not a bound query: the JSON path executes chunks from the
    // stream's pull() after the request's pinned connection is released (#4686),
    // so each chunk must be rebuildable against a fresh tenant transaction.
    let buildQuery: ((client: DbClient) => ExportQuery) | null = null;

    const tenantFilter = (table: { tenantId: PgColumn; deletedAt?: PgColumn }, scope?: SQL | undefined) =>
      and(
        eq(table.tenantId, ctx.tenantId),
        table.deletedAt ? isNull(table.deletedAt) : undefined,
        // #2677 — each of these entities' own list route narrows to
        // `assigned_to = me OR created_by = me` when the role lacks
        // `<entity>.view_all`; this read the whole tenant for up to 10k rows.
        // `companies` is deliberately left out: `companies.view_all` is defined
        // (`lib/permissions/definitions.ts:43`) and enforced nowhere, so scoping
        // only the export would make it stricter than the list — that gap is
        // #2597's, not this one.
        scope,
      );

    // #1048: select an explicit, business-meaningful column set per entity
    // instead of db.select() (which fetches ALL columns — 50+ on wide tables,
    // including large jsonb blobs like customFields/metadata — for up to 10k
    // rows, transferring hundreds of MB). These are the fields a user actually
    // wants in an export; heavy jsonb and internal columns are intentionally
    // omitted.
    switch (entity) {
      case 'contacts':
        buildQuery = (client) => client.select({
          id: contacts.id,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
          email: contacts.email,
          phone: contacts.phone,
          mobilePhone: contacts.mobilePhone,
          jobTitle: contacts.jobTitle,
          department: contacts.department,
          companyId: contacts.companyId,
          assignedTo: contacts.assignedTo,
          leadSource: contacts.leadSource,
          leadStatus: contacts.leadStatus,
          lifecycleStage: contacts.lifecycleStage,
          score: contacts.score,
          city: contacts.city,
          state: contacts.state,
          country: contacts.country,
          isCustomer: contacts.isCustomer,
          createdAt: contacts.createdAt,
          updatedAt: contacts.updatedAt,
        }).from(contacts).where(tenantFilter(contacts, and(
          ownerScope(ctx, 'contacts.view_all', contacts),
          eq(contacts.isArchived, false),
        )));
        break;
      case 'companies':
        buildQuery = (client) => client.select({
          id: companies.id,
          name: companies.name,
          domain: companies.domain,
          industry: companies.industry,
          companySize: companies.companySize,
          annualRevenue: companies.annualRevenue,
          website: companies.website,
          phone: companies.phone,
          city: companies.city,
          state: companies.state,
          country: companies.country,
          isCustomer: companies.isCustomer,
          createdAt: companies.createdAt,
          updatedAt: companies.updatedAt,
        }).from(companies).where(tenantFilter(companies));
        break;
      case 'deals':
        buildQuery = (client) => client.select({
          id: deals.id,
          title: deals.title,
          amount: deals.amount,
          stageId: deals.stageId,
          pipelineId: deals.pipelineId,
          contactId: deals.contactId,
          companyId: deals.companyId,
          assignedTo: deals.assignedTo,
          closeDate: deals.closeDate,
          createdAt: deals.createdAt,
          updatedAt: deals.updatedAt,
        }).from(deals).where(tenantFilter(deals, and(
          ownerScope(ctx, 'deals.view_all', deals),
          notArchived(),
        )));
        break;
      case 'leads':
        buildQuery = (client) => client.select({
          id: leads.id,
          firstName: leads.firstName,
          lastName: leads.lastName,
          email: leads.email,
          phone: leads.phone,
          companyName: leads.companyName,
          title: leads.title,
          source: leads.source,
          leadStatus: leads.leadStatus,
          score: leads.score,
          value: leads.value,
          assignedTo: leads.assignedTo,
          lifecycleStage: leads.lifecycleStage,
          city: leads.city,
          state: leads.state,
          country: leads.country,
          isConverted: leads.isConverted,
          createdAt: leads.createdAt,
          updatedAt: leads.updatedAt,
        }).from(leads).where(tenantFilter(leads, ownerScope(ctx, 'leads.view_all', leads)));
        break;
      case 'tasks':
        buildQuery = (client) => client.select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          priority: tasks.priority,
          status: tasks.status,
          dueDate: tasks.dueDate,
          completed: tasks.completed,
          completedAt: tasks.completedAt,
          assignedTo: tasks.assignedTo,
          contactId: tasks.contactId,
          dealId: tasks.dealId,
          companyId: tasks.companyId,
          leadId: tasks.leadId,
          createdAt: tasks.createdAt,
          updatedAt: tasks.updatedAt,
        }).from(tasks).where(tenantFilter(tasks, ownerScope(ctx, 'tasks.view_all', tasks)));
        break;
      // Finder2 #8: this read every activity of the tenant. Scoped through
      // each row's parent record (or its actor), and tombstones skipped.
      case 'activities':
        buildQuery = (client) => client.select({
          id: activities.id,
          entityType: activities.entityType,
          entityId: activities.entityId,
          eventType: activities.eventType,
          action: activities.action,
          description: activities.description,
          userId: activities.userId,
          contactId: activities.contactId,
          dealId: activities.dealId,
          companyId: activities.companyId,
          leadId: activities.leadId,
          createdAt: activities.createdAt,
        }).from(activities).where(tenantFilter(activities, activityOwnerScope(ctx)));
        break;
    }

    // Finder2 #8: the per-entity export routes drop the columns the role may
    // not read (field_permissions); this workspace-wide export did not, so one
    // call returned e.g. a hidden deals.amount. Every CSV batch and JSON chunk
    // goes through the same projection.
    const project = (rows: Record<string, unknown>[]) => enforceFieldRead(ctx, entity, rows);

    const exportLimit = await dataTransferRowLimit(db, ctx.tenantId, 'export');

    if (format === 'csv') {
      const csvHeaders = {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${entity}-export.csv"`,
      };

      const fetched = await buildQuery!(db).orderBy(sql`id`).limit(exportLimit + 1);

      if (fetched.length > exportLimit) {
        return NextResponse.json(
          apiFail('PAYLOAD_TOO_LARGE', dataTransferLimitMessage('export', exportLimit)),
          { status: 413 },
        );
      }

      if (fetched.length === 0) {
        return new NextResponse('', { status: 200, headers: csvHeaders });
      }
      const data = await project(fetched);

      // Stream the CSV incrementally rather than concatenating every row into a
      // single in-memory string. #1544 F6: large exports (up to 10k rows here,
      // and far more on load tests) must not hold the whole serialized CSV in
      // memory at once. The header row is emitted first, then each data row is
      // encoded and enqueued one at a time. Content/format is unchanged:
      // headers derived from the first row's keys, escapeCSV on every cell,
      // '\n' line separator.
      const rows = data;
      // Header = keys present in every projected row, so a stripped column
      // cannot survive as a header with empty cells.
      let headers = Object.keys(rows[0] ?? {});
      for (const row of rows) headers = headers.filter((h) => h in row);
      const encoder = new TextEncoder();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Header row.
          controller.enqueue(encoder.encode(headers.join(',')));
          // Data rows, each prefixed with the line separator so the output
          // matches headers + rows joined by '\n' exactly (no trailing newline).
          for (const row of rows) {
            const line = headers
              .map(h => escapeCSV((row as Record<string, unknown>)[h]))
              .join(',');
            controller.enqueue(encoder.encode('\n' + line));
          }
          controller.close();
        },
      });

      return new NextResponse(stream, { status: 200, headers: csvHeaders });
    }

    // #1987: the JSON path used to materialize up to 10k rows (5-15MB) in one
    // query, pinning a pooled connection for the whole round trip and holding
    // the result plus the serialized body in memory at once. Stream the exact
    // same body shape ({ data, meta }) in 1k-row chunks, deterministic order.
    const CHUNK_SIZE = 1000;
    const MAX_ROWS = exportLimit;
    const exportedAt = new Date().toISOString();
    const encoder = new TextEncoder();
    let offset = 0;
    let total = 0;
    let headerSent = false;
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (closed) return;
          if (!headerSent) {
            controller.enqueue(encoder.encode('{"data":['));
            headerSent = true;
          }
          // #4686: pull() runs after withApiRoute released the request's
          // pinned client, and this stream inherited that dead pin. Exit it
          // and read each chunk in a fresh tenant transaction (SET LOCAL
          // GUCs) so the query runs on a connection this stream owns.
          const rows: Record<string, unknown>[] = await withoutPinnedConnection(() =>
            withTenantDb(ctx.tenantId, ctx.userId, async (tx) => {
              const chunk = buildQuery!(tx)
                .orderBy(sql`id`)
                .limit(CHUNK_SIZE)
                .offset(offset);
              return await chunk as Record<string, unknown>[];
            }));
          // The projection reads field_permissions, so it also runs outside
          // the dead pin (#4686).
          const visibleRows = await withoutPinnedConnection(() => project(rows));
          for (const row of visibleRows) {
            controller.enqueue(encoder.encode(`${total > 0 ? ',' : ''}${JSON.stringify(row)}`));
            total++;
          }
          offset += CHUNK_SIZE;
          if (rows.length < CHUNK_SIZE || offset >= MAX_ROWS) {
            controller.enqueue(encoder.encode(
              `],"meta":{"entity":${JSON.stringify(entity)},"total":${total},"exported_at":${JSON.stringify(exportedAt)},"limit":${exportLimit},"truncated":${total >= MAX_ROWS},"format":"json"}}`,
            ));
            controller.close();
            closed = true;
          }
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  } catch (err) {
    return apiError(err);
  }
});
