/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { productTemplates } from '@/drizzle/schema';
import { eq, and, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { concurrencyGuardById } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { transitionStatus, transitionStatusResponse } from '@/lib/state/transition';
import { allowedFromStatus } from '@/lib/state/transitions';
import { apiFail } from '@/lib/api/api-envelope';

export const GET = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const { id } = await params;

    const [template] = await db
      .select()
      .from(productTemplates)
      .where(and(eq(productTemplates.id, id), sql`${productTemplates.deletedAt} IS NULL`));

    if (!template) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Template not found'), { status: 404 });
    }

    // The editor and the PATCH contract speak snake_case for the three JSON
    // arrays (`custom_fields`, `pipelines`, `automations`), while the Drizzle
    // row exposes camelCase properties. Without these aliases the editor read
    // `undefined.length` and crashed on every template.
    return NextResponse.json({
      data: {
        ...template,
        custom_fields: template.customFields,
        pipelines: template.pipelines,
        automations: template.automations,
      },
    });
  } catch (err: unknown) {
    await logError({ error: err, context: 'superadmin/templates/[id] GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

const updateTemplateSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  slug: z.string().min(1).max(100).optional(),
  description: z.string().max(2000).optional(),
  icon: z.string().max(100).optional(),
  modules: z.array(z.string()).optional(),
  custom_fields: z.array(z.record(z.string(), z.unknown())).optional(),
  pipelines: z.array(z.record(z.string(), z.unknown())).optional(),
  automations: z.array(z.record(z.string(), z.unknown())).optional(),
  status: z.enum(['active', 'draft', 'archived']).optional(),
  is_builtin: z.boolean().optional(),
  updated_at: z.string().datetime().optional(),
});

export const PATCH = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const { id } = await params;
    const body = await readJsonBody(req);
    const validated = validateBody(updateTemplateSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const updates: Record<string, unknown> = {};
    if (v.name !== undefined) updates['name'] = v.name;
    if (v.slug !== undefined) updates['slug'] = v.slug;
    if (v.description !== undefined) updates['description'] = v.description;
    if (v.icon !== undefined) updates['icon'] = v.icon;
    if (v.modules !== undefined) updates['modules'] = v.modules;
    if (v.custom_fields !== undefined) updates['customFields'] = v.custom_fields;
    if (v.pipelines !== undefined) updates['pipelines'] = v.pipelines;
    if (v.automations !== undefined) updates['automations'] = v.automations;
    if (v.status !== undefined) updates['status'] = v.status;
    if (v.is_builtin !== undefined) updates['isBuiltin'] = v.is_builtin;

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(apiFail('BAD_REQUEST', 'No valid update fields provided'), { status: 400 });
    }

    updates['updatedAt'] = new Date();

    const [existing] = await db
      .select({ updatedAt: productTemplates.updatedAt, isBuiltin: productTemplates.isBuiltin })
      .from(productTemplates)
      .where(and(eq(productTemplates.id, id), sql`${productTemplates.deletedAt} IS NULL`))
      .limit(1);
    if (!existing) return NextResponse.json(apiFail('NOT_FOUND', 'Template not found'), { status: 404 });

    // #2633: builtin rows are the 0128-seeded copies of the shipped templates.
    // Editing their blueprint would desync them from code and every future
    // re-seed, so builtins only accept status/description (and icon, cosmetic).
    if (existing.isBuiltin) {
      for (const k of Object.keys(updates)) {
        if (!['status', 'description', 'icon', 'updatedAt'].includes(k)) delete updates[k];
      }
      if (Object.keys(updates).length === 1) { // only updatedAt survived
        return NextResponse.json(apiFail('BAD_REQUEST', 'Built-in templates: only status, description and icon are editable'), { status: 400 });
      }
    }

    const expectedUpdatedAt = new Date(v.updated_at ?? existing.updatedAt!);
    const guard = await concurrencyGuardById(db, productTemplates, id, expectedUpdatedAt);
    if (guard) return guard;

    const [updated] = await db
      .update(productTemplates)
      .set(updates)
      .where(and(
        eq(productTemplates.id, id),
        sql`${productTemplates.deletedAt} IS NULL`,
        eq(productTemplates.updatedAt, expectedUpdatedAt),
      ))
      .returning();

    if (!updated) return NextResponse.json(apiFail('CONFLICT', 'Template was modified by another user — please refresh'), { status: 409 });

    return NextResponse.json({ data: updated });
  } catch (err: unknown) {
    await logError({ error: err, context: 'superadmin/templates/[id] PATCH', requestMethod: 'PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest,
  { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Forbidden'), { status: 403 });

    const { id } = await params;

    // #3407: the archive write used to claim only `deleted_at IS NULL`, so a
    // second DELETE on an already-archived template restamped the tombstone and
    // answered 200. The status rule lives in lib/templates/transitions.ts and
    // the same from-set travels into the UPDATE's WHERE under the row lock, so
    // a concurrent archive can't both win. Zero rows is a lost claim, not a
    // successful no-op.
    const from = allowedFromStatus('productTemplates', 'archived');
    const outcome = await transitionStatus(db, {
      table: productTemplates,
      id,
      from,
      to: 'archived',
      patch: { deletedAt: new Date() },
    });
    if (!outcome.ok) return transitionStatusResponse('Template', from, 'archived', outcome);

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    await logError({ error: err, context: 'superadmin/templates/[id] DELETE', requestMethod: 'DELETE' });
    return apiError(err);
  }
});
