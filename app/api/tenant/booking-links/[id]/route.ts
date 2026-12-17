/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Tenant-side booking-link edit/delete (#4628).
 *
 *   PATCH  /api/tenant/booking-links/[id]   update window/duration/active
 *   DELETE /api/tenant/booking-links/[id]   soft delete (frees the slug)
 *
 * Every statement filters on both id and tenant id; RLS is the second wall,
 * not the first.
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { bookingLinks } from '@/drizzle/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { updateBookingLinkSchema } from '@/lib/api/schemas/booking';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

export const PATCH = withApiRoute(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const limited = await rateLimitMutating(request, 'bookingLinks', 'patch');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'calendar.manage');
    if (deny) return deny;

    const { id } = await params;
    const body = await readJsonBody(request);
    const validated = validateBody(updateBookingLinkSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const [row] = await db
      .update(bookingLinks)
      .set({
        ...(v.title !== undefined ? { title: v.title } : {}),
        ...(v.description !== undefined ? { description: v.description } : {}),
        ...(v.duration_minutes !== undefined ? { durationMinutes: v.duration_minutes } : {}),
        ...(v.buffer_minutes !== undefined ? { bufferMinutes: v.buffer_minutes } : {}),
        ...(v.timezone !== undefined ? { timezone: v.timezone } : {}),
        ...(v.availability !== undefined ? { availability: v.availability } : {}),
        ...(v.is_active !== undefined ? { isActive: v.is_active } : {}),
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(and(eq(bookingLinks.id, id), eq(bookingLinks.tenantId, ctx.tenantId), isNull(bookingLinks.deletedAt)))
      .returning({ id: bookingLinks.id, slug: bookingLinks.slug, isActive: bookingLinks.isActive });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Booking link not found'), { status: 404 });
    return NextResponse.json({ data: { id: row.id, slug: row.slug, is_active: row.isActive } });
  },
);

export const DELETE = withApiRoute(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const limited = await rateLimitMutating(request, 'bookingLinks', 'delete');
    if (limited) return limited;

    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'calendar.manage');
    if (deny) return deny;

    const { id } = await params;
    const [row] = await db
      .update(bookingLinks)
      .set({ deletedAt: new Date(), deletedBy: ctx.userId, updatedAt: new Date() })
      .where(and(eq(bookingLinks.id, id), eq(bookingLinks.tenantId, ctx.tenantId), isNull(bookingLinks.deletedAt)))
      .returning({ id: bookingLinks.id });

    if (!row) return NextResponse.json(apiFail('NOT_FOUND', 'Booking link not found'), { status: 404 });
    return NextResponse.json({ data: { id: row.id, deleted: true } });
  },
);
