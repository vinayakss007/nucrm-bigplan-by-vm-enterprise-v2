/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { db } from '@/drizzle/db';
import { chatSessions } from '@/drizzle/schema/chat';
import { eq, and, desc, ne, sql, type SQL } from 'drizzle-orm';
import { createChatSession } from '@/lib/chat';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';
import { parseLimitOffset } from '@/lib/api/query-params';

const createSessionSchema = z.object({
  visitorId: z.string().min(1),
  visitorName: z.string().optional(),
  visitorEmail: z.string().email().optional(),
  channel: z.string().optional(),
});

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const moduleGate = await requireModule(ctx.tenantId, 'service-helpdesk', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

 
 
    const filters: SQL[] = [eq(chatSessions.tenantId, ctx.tenantId)];
    if (status) {
      filters.push(eq(chatSessions.status, status));
    } else {
      // By default, get non-closed sessions
      filters.push(ne(chatSessions.status, 'closed'));
    }

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(chatSessions)
      .where(and(...filters));

    const data = await db.select()
      .from(chatSessions)
      .where(and(...filters))
      .orderBy(desc(chatSessions.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json({ data: stripTenantIdMany(data), total: countResult?.count ?? 0, limit, offset });
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'chat', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const moduleGate = await requireModule(ctx.tenantId, 'service-helpdesk', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    // #4513: opening a helpdesk session is the Service module's manage action
    // (registry maps service-helpdesk to tickets.view/tickets.manage).
    const permErr = requirePerm(ctx, 'tickets.manage');
    if (permErr) return permErr;

    const body = await readJsonBody(req);
    const validated = validateBody(createSessionSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    const session = await createChatSession({
      visitorId: v.visitorId,
      tenantId: ctx.tenantId,
      visitorName: v.visitorName,
      visitorEmail: v.visitorEmail,
      channel: v.channel,
    });

    return NextResponse.json({ data: stripTenantId(session as Record<string, unknown>) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
});
