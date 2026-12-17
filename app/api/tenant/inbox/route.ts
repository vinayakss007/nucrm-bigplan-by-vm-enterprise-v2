/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, emailThreads } from '@/drizzle/schema';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';

/**
 * GET /api/tenant/inbox
 *
 * #4762: the synced threads, newest first, with the linked contact. Owner
 * scope comes from the tenant RLS context, like every other tenant list.
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const { searchParams } = new URL(request.url);
    const { limit } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const unreadOnly = searchParams.get('unread') === 'true';

    const rows = await db
      .select({
        id: emailThreads.id,
        subject: emailThreads.subject,
        contactId: emailThreads.contactId,
        contactFirstName: contacts.firstName,
        contactLastName: contacts.lastName,
        contactEmail: contacts.email,
        lastMessageAt: emailThreads.lastMessageAt,
        messageCount: emailThreads.messageCount,
        unreadCount: emailThreads.unreadCount,
      })
      .from(emailThreads)
      .leftJoin(contacts, eq(contacts.id, emailThreads.contactId))
      .where(and(
        eq(emailThreads.tenantId, ctx.tenantId),
        isNull(emailThreads.deletedAt),
        unreadOnly ? sql`${emailThreads.unreadCount} > 0` : undefined,
      ))
      .orderBy(desc(emailThreads.lastMessageAt))
      .limit(limit);

    return NextResponse.json({ data: rows });
  } catch (err) {
    return apiError(err);
  }
});
