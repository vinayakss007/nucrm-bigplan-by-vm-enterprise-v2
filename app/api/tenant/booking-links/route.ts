/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Tenant-side booking-link management (#4628).
 *
 *   GET  /api/tenant/booking-links          list this workspace's links
 *   POST /api/tenant/booking-links          create one
 *
 * The host is always the authenticated caller: a body-supplied host id would
 * be an assignment across identities the RLS context cannot verify. The
 * caller's display name is snapshotted onto the link because `users` is not
 * readable across identities under RLS (the public page cannot join it).
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { bookingLinks, users } from '@/drizzle/schema';
import { and, eq, isNull, desc } from 'drizzle-orm';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { createBookingLinkSchema } from '@/lib/api/schemas/booking';
import { withApiRoute } from '@/lib/api/with-api-route';

function shape(row: {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  durationMinutes: number;
  bufferMinutes: number;
  timezone: string;
  availability: unknown;
  isActive: boolean;
  hostName: string | null;
  createdAt: Date;
  updatedAt: Date | null;
}) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    duration_minutes: row.durationMinutes,
    buffer_minutes: row.bufferMinutes,
    timezone: row.timezone,
    availability: row.availability,
    is_active: row.isActive,
    host_name: row.hostName,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export const GET = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  const deny = requirePerm(ctx, 'calendar.manage');
  if (deny) return deny;

  const rows = await db
    .select({
      id: bookingLinks.id,
      slug: bookingLinks.slug,
      title: bookingLinks.title,
      description: bookingLinks.description,
      durationMinutes: bookingLinks.durationMinutes,
      bufferMinutes: bookingLinks.bufferMinutes,
      timezone: bookingLinks.timezone,
      availability: bookingLinks.availability,
      isActive: bookingLinks.isActive,
      hostName: bookingLinks.hostName,
      createdAt: bookingLinks.createdAt,
      updatedAt: bookingLinks.updatedAt,
    })
    .from(bookingLinks)
    .where(and(eq(bookingLinks.tenantId, ctx.tenantId), isNull(bookingLinks.deletedAt)))
    .orderBy(desc(bookingLinks.createdAt));

  return NextResponse.json({ data: rows.map(shape) });
});

export const POST = withApiRoute(async (request: NextRequest) => {
  const limited = await rateLimitMutating(request, 'bookingLinks', 'post');
  if (limited) return limited;

  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  const deny = requirePerm(ctx, 'calendar.manage');
  if (deny) return deny;

  const body = await readJsonBody(request);
  const validated = validateBody(createBookingLinkSchema, body);
  if (validated instanceof NextResponse) return validated;
  const v = validated.data;

  const [me] = await db
    .select({ fullName: users.fullName })
    .from(users)
    .where(eq(users.id, ctx.userId))
    .limit(1);

  const [row] = await db
    .insert(bookingLinks)
    .values({
      tenantId: ctx.tenantId,
      hostUserId: ctx.userId,
      hostName: me?.fullName ?? null,
      slug: v.slug,
      title: v.title,
      description: v.description ?? null,
      durationMinutes: v.duration_minutes,
      bufferMinutes: v.buffer_minutes,
      timezone: v.timezone,
      availability: v.availability,
      isActive: v.is_active ?? true,
      createdBy: ctx.userId,
    })
    .returning({
      id: bookingLinks.id,
      slug: bookingLinks.slug,
      title: bookingLinks.title,
      description: bookingLinks.description,
      durationMinutes: bookingLinks.durationMinutes,
      bufferMinutes: bookingLinks.bufferMinutes,
      timezone: bookingLinks.timezone,
      availability: bookingLinks.availability,
      isActive: bookingLinks.isActive,
      hostName: bookingLinks.hostName,
      createdAt: bookingLinks.createdAt,
      updatedAt: bookingLinks.updatedAt,
    });

  return NextResponse.json({ data: shape(row!) }, { status: 201 });
});
