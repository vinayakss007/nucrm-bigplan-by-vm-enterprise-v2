/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Daily notification digest (#4088). Groups unread notifications per member,
 * honours the per-event email channel preference, and sends one email per member.
 */
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { notifications, tenantMembers, users } from '@/drizzle/schema';
import { verifyCronSecret } from '@/lib/auth/cron';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { NO_USER_SENTINEL, withTenantContext } from '@/lib/db/rls';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import {
  buildDigestRecipients,
  type UnreadNotificationRow,
  type DigestMember,
} from '@/lib/notifications/digest';
import { runtimeAppUrlEnv } from '@/lib/app-url';

const JOB = 'notification-digest';
const WINDOW_MS = 24 * 60 * 60 * 1000;
const LOCK_SECONDS = 24 * 60 * 60;

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: JOB })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  const refusal = await refuseIfCronLockHeld('cron:notification-digest', LOCK_SECONDS);
  if (refusal) return refusal;

  const since = new Date(Date.now() - WINDOW_MS);
  const appUrl = runtimeAppUrlEnv() ?? '';
  let emailsSent = 0;
  let emailsRejected = 0;

  try {
    const sweep = await sweepTenants(`cron/${JOB}`, async (tenantId) => {
      const unread = await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
        tx.select({
          userId: notifications.userId,
          count: sql<number>`count(*)::int`,
          titles: sql<string[]>`array_agg(${notifications.title} ORDER BY ${notifications.createdAt} DESC)`,
          types: sql<string[]>`array_agg(DISTINCT ${notifications.type})`,
        })
          .from(notifications)
          .where(and(
            eq(notifications.tenantId, tenantId),
            isNull(notifications.readAt),
            isNull(notifications.deletedAt),
            gte(notifications.createdAt, since),
          ))
          .groupBy(notifications.userId)
      );

      if (unread.length === 0) return;

      const memberRows = await withTenantContext(tenantId, NO_USER_SENTINEL, (tx) =>
        tx.select({
          userId: tenantMembers.userId,
          email: users.email,
          fullName: users.fullName,
          notificationPrefs: tenantMembers.notificationPrefs,
        })
          .from(tenantMembers)
          .innerJoin(users, eq(users.id, tenantMembers.userId))
          .where(and(
            eq(tenantMembers.tenantId, tenantId),
            eq(tenantMembers.status, 'active'),
            inArray(tenantMembers.userId, unread.map((row) => row.userId)),
          ))
      );

      const recipients = buildDigestRecipients(
        unread as UnreadNotificationRow[],
        memberRows as DigestMember[],
        appUrl,
      );

      for (const recipient of recipients) {
        try {
          const result = await sendEmail({
            to: recipient.email,
            subject: recipient.subject,
            html: renderEmailLayout({ bodyHtml: recipient.html, title: recipient.subject }),
            text: recipient.text,
          });
          if (!result.success) {
            emailsRejected++;
            void logError({
              error: result.error ?? 'provider rejection',
              context: 'cron/notification-digest email',
              level: 'warning',
            });
          } else {
            emailsSent++;
          }
        } catch (err) {
          emailsRejected++;
          void logError({ error: err, context: 'cron/notification-digest email', level: 'warning' });
        }
      }
    });

    // A tenant whose sweep threw got no digest at all — that is a failed run
    // even when every send that did happen was accepted.
    const ok = sweep.failed.length === 0 && emailsRejected === 0;
    return NextResponse.json({
      ok,
      tenants_visited: sweep.visited,
      tenant_failures: sweep.failed.length,
      emails_sent: emailsSent,
      emails_rejected: emailsRejected,
    }, { status: ok ? 200 : 502 });
  } catch (error) {
    void logError({ error, context: `cron/${JOB}` });
    return apiError(error);
  }
}

export const POST = instrumentCronRun('notification-digest', cronRouteHandler);
