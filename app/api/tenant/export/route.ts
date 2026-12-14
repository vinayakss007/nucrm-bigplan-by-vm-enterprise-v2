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
import { readJsonBody } from '@/lib/api/validate';
import { escapeCSV } from '@/lib/export';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { ownerScope } from '@/lib/api/owner-scope';
import { withApiRoute } from '@/lib/api/with-api-route';
import { withoutPinnedConnection } from '@/lib/db/request-connection';
import { withTenantDb } from '@/lib/db';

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

    const body = await readJsonBody(request);
    const { entity, format = 'json' } = body as { entity: string; format?: string };

    if (!entity) {
      return NextResponse.json({ error: 'entity is required' }, { status: 400 });
    }

    const validEntities = ['contacts', 'companies', 'deals', 'leads', 'tasks', 'activities'];
    if (!validEntities.includes(entity)) {
      return NextResponse.json({ error: `Invalid entity. Must be one of: ${validEntities.join(', ')}` }, { status: 400 });
    }

    // #1987: build the query instead of eagerly loading up to 10k rows into
    // memory for the JSON path; the CSV path still materializes (it streams
    // row-by-row into the response but reads in one round-trip).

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
    const buildQuery = (client: typeof db): ExportQuery => {
      switch (entity) {
        case 'contacts':
          return client.select({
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
        case 'companies':
          return client.select({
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
        case 'deals':
          return client.select({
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
        case 'leads':
          return client.select({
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
        case 'tasks':
          return client.select({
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
        case 'activities':
          return client.select({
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
          }).from(activities).where(eq(activities.tenantId, ctx.tenantId));
      }
      // entity was validated against validEntities above.
      throw new Error(`unhandled entity ${entity}`);
    };

    // The CSV path reads inside the handler, so the pinned client is valid.
    const query = buildQuery(db);

    if (format === 'csv') {
      const csvHeaders = {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${entity}-export.csv"`,
      };

      const data = await query!.orderBy(sql`id`).limit(10000);

      if (data.length === 0) {
        return new NextResponse('', { status: 200, headers: csvHeaders });
      }

      // Stream the CSV incrementally rather than concatenating every row into a
      // single in-memory string. #1544 F6: large exports (up to 10k rows here,
      // and far more on load tests) must not hold the whole serialized CSV in
      // memory at once. The header row is emitted first, then each data row is
      // encoded and enqueued one at a time. Content/format is unchanged:
      // headers derived from the first row's keys, escapeCSV on every cell,
      // '\n' line separator.
      const rows = data;
      const headers = Object.keys(rows[0]!);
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
    const MAX_ROWS = 10000;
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
          // #4686: pull() runs after the handler returned and the pinned client
          // was released, but this stream was created inside the pinned scope,
          // so its callbacks inherit that AsyncLocalStorage pin. A query object
          // is bound to the client it was built from, so wrapping the existing
          // one is not enough: exit the pin and rebuild the query on a fresh
          // tenant transaction (RLS GUCs set with SET LOCAL) per chunk.
          const rows = await withoutPinnedConnection(() =>
            withTenantDb(ctx.tenantId, ctx.userId, async (tx) =>
              buildQuery(tx as unknown as typeof db)
                .orderBy(sql`id`)
                .limit(CHUNK_SIZE)
                .offset(offset)));
          for (const row of rows) {
            controller.enqueue(encoder.encode(`${total > 0 ? ',' : ''}${JSON.stringify(row)}`));
            total++;
          }
          offset += CHUNK_SIZE;
          if (rows.length < CHUNK_SIZE || offset >= MAX_ROWS) {
            controller.enqueue(encoder.encode(
              `],"meta":{"entity":${JSON.stringify(entity)},"total":${total},"exported_at":${JSON.stringify(exportedAt)},"format":"json"}}`,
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
