/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateFormSchema } from '@/lib/api/schemas';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { forms, formSubmissions, contacts } from '@/drizzle/schema';
import { eq, and, desc } from 'drizzle-orm';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isEntityId } from '@/lib/id';
import { stripTenantId } from '@/lib/api/strip-tenant-id';

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const { id } = await params;
    if (!isEntityId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const form = await db.query.forms.findFirst({
      where: and(eq(forms.id, id), eq(forms.tenantId, ctx.tenantId))
    });

    if (!form) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const submissions = await db.select({
      id: formSubmissions.id,
      data: formSubmissions.data,
      contactId: formSubmissions.contactId,
      submittedBy: formSubmissions.submittedBy,
      sourceUrl: formSubmissions.sourceUrl,
      createdAt: formSubmissions.createdAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      contactEmail: contacts.email
    })
    .from(formSubmissions)
    .leftJoin(contacts, eq(contacts.id, formSubmissions.contactId))
    .where(eq(formSubmissions.formId, id))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(50);

    return NextResponse.json({ data: { ...stripTenantId(form), submissions } });
 
 
  } catch (err) { return apiError(err); }
});

export const PATCH = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'forms', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const { id } = await params;
    if (!isEntityId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const raw = await readJsonBody(req);
    const validated = validateBody(updateFormSchema, raw);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Optimistic concurrency: reject if another update happened since client read
    const expectedUpdatedAt = raw.expectedUpdatedAt ? new Date(raw.expectedUpdatedAt) : null;
    const guard = await concurrencyGuard(db, forms, id, ctx.tenantId, expectedUpdatedAt);
    if (guard) return guard;
    
 
 
    const updateData: Partial<typeof forms.$inferInsert> = { updatedAt: new Date(), updatedBy: ctx.userId };
    if (v.name !== undefined) updateData.name = v.name;
    if (v.description !== undefined) updateData.description = v.description;
    if (v.fields !== undefined) updateData.fields = v.fields;
    if (v.is_active !== undefined) updateData.isActive = v.is_active;
    if (raw.settings !== undefined) updateData.settings = raw.settings;

    const [row] = await db
      .update(forms)
      .set(updateData)
      .where(and(eq(forms.id, id), eq(forms.tenantId, ctx.tenantId)))
      .returning();

    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const { tenantId: _tenantId, ...safe } = row as typeof row & { tenantId?: string };
    return NextResponse.json({ data: safe });
 
 
  } catch (err) { return apiError(err); }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'forms', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    const { id } = await params;
    if (!isEntityId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    await db.update(forms).set({ deletedAt: new Date() }).where(and(eq(forms.id, id), eq(forms.tenantId, ctx.tenantId)));
    return NextResponse.json({ ok: true });
 
 
  } catch (err) { return apiError(err); }
});
