/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { can, requireAuth, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { withTenantDb } from '@/lib/db';
import { contacts, emailThreads, integrations } from '@/drizzle/schema';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { isEntityId } from '@/lib/id';
import { hasRecordGrant } from '@/lib/rbac/record-scope';
import { inboxThreadScope } from '@/lib/email-sync/access';
import { GMAIL_INTEGRATION_TYPE, OUTLOOK_MAIL_INTEGRATION_TYPE } from '@/lib/email-sync/service';

/**
 * Can the caller open this contact? The same rule as GET /contacts/[id]:
 * without `contacts.view_all` only an assigned/created contact or a record
 * grant counts. Anything else answers 404 there, and here.
 */
async function contactVisible(ctx: AuthContext, contactId: string): Promise<boolean> {
  const [row] = await withTenantDb(ctx.tenantId, ctx.userId, (db) => db
    .select({ id: contacts.id, assignedTo: contacts.assignedTo, createdBy: contacts.createdBy })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)))
    .limit(1));
  if (!row) return false;
  if (can(ctx, 'contacts.view_all')) return true;
  if (row.assignedTo === ctx.userId || row.createdBy === ctx.userId) return true;
  return hasRecordGrant(ctx, 'contacts', row.id, 'read');
}

/**
 * GET /api/tenant/contacts/[id]/email-threads
 *
 * Flow review finding 4: the synced email threads linked to this contact, newest
 * first, so the contact page can list them and open each in the inbox. The
 * inbox scope (`inboxThreadScope`, finder4 #5) still applies on top of the
 * contact's own visibility. `mailboxConnected` (the email-sync status's
 * `connected`, for either provider) picks the page's empty state.
 */
export const GET = withApiRoute(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const contactId = (await params).id;
    if (!isEntityId(contactId) || !(await contactVisible(ctx, contactId))) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    }

    const { limit } = parseLimitOffset(new URL(request.url).searchParams, { defaultLimit: 20, maxLimit: 50 });
    const scope = await inboxThreadScope(ctx);
    const { rows, mailbox } = await withTenantDb(ctx.tenantId, ctx.userId, async (db) => {
      const rows = await db
        .select({
          id: emailThreads.id,
          subject: emailThreads.subject,
          lastMessageAt: emailThreads.lastMessageAt,
          messageCount: emailThreads.messageCount,
          unreadCount: emailThreads.unreadCount,
        })
        .from(emailThreads)
        .where(and(
          eq(emailThreads.tenantId, ctx.tenantId),
          eq(emailThreads.contactId, contactId),
          isNull(emailThreads.deletedAt),
          scope,
        ))
        .orderBy(desc(emailThreads.lastMessageAt))
        .limit(limit);

      const [mailbox] = await db
        .select({ id: integrations.id })
        .from(integrations)
        .where(and(
          eq(integrations.tenantId, ctx.tenantId),
          inArray(integrations.type, [GMAIL_INTEGRATION_TYPE, OUTLOOK_MAIL_INTEGRATION_TYPE]),
          eq(integrations.isActive, true),
          isNull(integrations.deletedAt),
        ))
        .limit(1);
      return { rows, mailbox };
    });

    return NextResponse.json({ data: rows, mailboxConnected: mailbox !== undefined });
  } catch (err) {
    return apiError(err);
  }
});
