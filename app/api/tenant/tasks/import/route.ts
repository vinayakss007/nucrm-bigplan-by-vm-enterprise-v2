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
import { withTenantContext } from '@/lib/db/rls';
import { tasks } from '@/drizzle/schema';
import { and, eq, sql } from 'drizzle-orm';
import { checkRateLimit } from '@/lib/rate-limit';
import { logAudit } from '@/lib/audit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { dataTransferRowLimit, dataTransferLimitMessage } from '@/lib/import/limits';
import { enforceFieldWrite } from '@/lib/rbac/enforce';
import { apiFail } from '@/lib/api/api-envelope';
import { parseCsv as parseCSV } from '@/lib/import/csv';
import { presentOnly, assigneeChecker } from '@/lib/import/update-existing';
import { importUpdateDenial } from '@/lib/import/update-existing-auth';


const TASK_COLUMN_MAP: Record<string, string> = {
  title: 'title', task: 'title', name: 'title', subject: 'title', task_name: 'title',
  description: 'description', notes: 'description', note: 'description', body: 'description', details: 'description',
  due_date: 'dueDate', duedate: 'dueDate', due: 'dueDate', deadline: 'dueDate',
  priority: 'priority',
  assigned_to: 'assignedTo', assignee: 'assignedTo', owner: 'assignedTo', owner_id: 'assignedTo',
  completed: 'completed', done: 'completed', status: 'completed',
  contact_id: 'contactId', deal_id: 'dealId', company_id: 'companyId',
};

const VALID_PRIORITY = ['low', 'medium', 'high', 'urgent'];

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const limited = await checkRateLimit(request, { action: 'task_csv_import', max: 10, windowMinutes: 60 });
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'tasks.create');
    if (deny) return deny;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(csvImportSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const { csv, skipDuplicates, updateExisting } = validated.data;

    const rows = parseCSV(csv);
    if (!rows.length) return NextResponse.json(apiFail('VALIDATION_ERROR', 'No data rows found in CSV'), { status: 400 });
    const rowLimit = await withTenantContext(ctx.tenantId, ctx.userId, (tx) => dataTransferRowLimit(tx, ctx.tenantId, 'import'));
    if (rows.length > rowLimit) return NextResponse.json(apiFail('PAYLOAD_TOO_LARGE', dataTransferLimitMessage('import', rowLimit)), { status: 413 });

    // Every read/write goes through the tenant-bound client: the raw pool
    // client has no tenant GUC and would silently return zero rows (#3405).
    const results = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
    const results = { imported: 0, updated: 0, skipped: 0, errors: [] as string[] };
    // finder4 #3: `assigned_to` must name an active member of this workspace.
    const isAssignable = assigneeChecker(tx, ctx.tenantId);

    for (const [index, row] of rows.entries()) {
      try {
        const mappedRaw: Record<string, string> = {};
        for (const [key, val] of Object.entries(row)) {
          const dbCol = TASK_COLUMN_MAP[key.toLowerCase().trim()];
          if (dbCol && val) mappedRaw[dbCol] = val;
        }

        // Field-level write permissions (same gate as the other importers).
        const toSnake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
        const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
        const { body: allowedSnake, stripped } = await enforceFieldWrite(
          ctx, 'tasks', Object.fromEntries(Object.entries(mappedRaw).map(([k, v]) => [toSnake(k), v])),
        );
        if (stripped.length > 0) results.errors.push(`Row ${index + 2}: role restrictions dropped ${stripped.join(', ')}`);
        const mapped: Record<string, string> = Object.fromEntries(
          Object.entries(allowedSnake).map(([k, v]) => [toCamel(k), v as string]),
        );

        const title = mapped.title?.trim();
        if (!title) {
          results.errors.push(`Row ${index + 2}: title is required`);
          results.skipped++;
          continue;
        }

        if (mapped.assignedTo && !(await isAssignable(mapped.assignedTo.trim()))) {
          results.errors.push(`Row ${index + 2}: assigned_to "${mapped.assignedTo}" is not an active member of this workspace`);
          results.skipped++;
          continue;
        }

        const priority = VALID_PRIORITY.includes((mapped.priority ?? '').toLowerCase())
          ? mapped.priority!.toLowerCase()
          : 'medium';
        const dueDate = mapped.dueDate ? new Date(mapped.dueDate) : null;
        if (dueDate && Number.isNaN(dueDate.getTime())) {
          results.errors.push(`Row ${index + 2}: invalid due_date "${mapped.dueDate}"`);
          results.skipped++;
          continue;
        }
        const completed = ['true', '1', 'yes', 'done', 'completed', 'closed'].includes(
          (mapped.completed ?? '').toLowerCase(),
        );

        if (skipDuplicates || updateExisting) {
          const [existing] = await tx
            .select({ id: tasks.id, assignedTo: tasks.assignedTo, createdBy: tasks.createdBy })
            .from(tasks)
            .where(and(
              eq(tasks.tenantId, ctx.tenantId),
              eq(tasks.title, title),
              dueDate ? eq(tasks.dueDate, dueDate) : sql`${tasks.dueDate} IS NULL`,
              sql`${tasks.deletedAt} IS NULL`,
            ))
            .limit(1);
          if (existing) {
            if (updateExisting) {
              // finder4 #3: skip a match this caller could not PATCH, and set
              // only the columns this row fills (title and due date are the
              // match key). An absent, empty or role-stripped cell, or an
              // unknown priority, leaves the stored value alone.
              const denial = await importUpdateDenial(ctx, 'tasks', existing);
              if (denial) {
                results.errors.push(`Row ${index + 2}: ${denial}`);
                results.skipped++;
                continue;
              }
              await tx.update(tasks).set({
                ...presentOnly({
                  description: mapped.description,
                  priority: VALID_PRIORITY.includes((mapped.priority ?? '').toLowerCase()) ? priority : undefined,
                  completed: mapped.completed !== undefined ? completed : undefined,
                }),
                updatedAt: new Date(),
              }).where(eq(tasks.id, existing.id));
              results.updated++;
            } else {
              results.skipped++;
            }
            continue;
          }
        }

        await tx.insert(tasks).values({
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
          title,
          description: mapped.description ?? null,
          priority,
          dueDate,
          completed,
          assignedTo: mapped.assignedTo || null,
          contactId: mapped.contactId || null,
          dealId: mapped.dealId || null,
          companyId: mapped.companyId || null,
        });
        results.imported++;
      } catch (rowErr) {
        results.errors.push(`Row ${index + 2}: ${rowErr instanceof Error ? rowErr.message : String(rowErr)}`);
        results.skipped++;
      }
    }
    return results;
    });

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'tasks.imported',
      entityType: 'task',
      newData: { imported: results.imported, updated: results.updated, skipped: results.skipped, errors: results.errors.length },
    });

    return NextResponse.json({ ok: true, results });
  } catch (err) {
    await logError({ error: err, context: 'tenant/tasks/import POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
