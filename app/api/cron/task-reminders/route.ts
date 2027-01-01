/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { tasks, tenantMembers, users, contacts, notifications } from '@/drizzle/schema';
import { eq, and, isNull, sql, inArray, gte, lt, gt, asc, or } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { createNotification } from '@/lib/notifications';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeHtml } from '@/lib/email/escape-html';

// Both reminder buckets are drained in ordered keyset pages, never a bare
// .limit(200): an unordered cap silently drops every task past the cap for
// the day (the job's own #2224 marker then makes the loss permanent — the
// tasks that were cut never got a marker, and tomorrow they are in the
// overdue bucket, again unordered). Keyset on (dueDate, id) makes each page
// strictly advance, so the sweep always terminates and the counters in the
// response are true totals, not capped lengths. (#3047 batch doctrine;
// sla-check.ts is the reference shape.)
const PAGE_SIZE = 200;
const MAX_PAGES_PER_BUCKET = 1000; // 200k tasks/tenant/bucket — unreachable; a cursor that cannot advance must fail loudly, not spin.

interface TaskCursor {
  dueDate: Date;
  id: string;
}

function nextCursor<T extends { dueDate: Date | null; id: string }>(batch: readonly T[]): TaskCursor {
  const last = batch[batch.length - 1];
  if (!last) {
    throw new Error('task-reminders: keyset cursor requested on an empty page — aborting tenant sweep');
  }
  if (!last.dueDate) {
    throw new Error('task-reminders: row with NULL dueDate inside the due window — aborting keyset paging for this tenant');
  }
  return { dueDate: last.dueDate, id: last.id };
}

function cursorCond(cursor: TaskCursor | null) {
  if (!cursor) return undefined;
  return or(
    gt(tasks.dueDate, cursor.dueDate),
    and(eq(tasks.dueDate, cursor.dueDate), gt(tasks.id, cursor.id)),
  );
}

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'task-reminders' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:task-reminders', 1800);
  if (refusal) return refusal;
  try {
    const today = new Date().toISOString().split('T')[0];
    // Half-open UTC ranges on the raw timestamp columns keep idx_tasks_due_date
    // and the notifications time index usable; casting the column to ::date
    // forces a full scan (#4059).
    const dayStart = new Date(`${today}T00:00:00.000Z`);
    const nextDayStart = new Date(dayStart.getTime() + 86_400_000);
    const threeDaysAgoStart = new Date(dayStart.getTime() - 3 * 86_400_000);

    let dueTodayCount = 0;
    let overdueCount = 0;
    let notified = 0;
    let notifyFailed = 0;
    let emailFailed = 0;
    // #2224: this job fires hourly, so without an already-notified marker every
    // due/overdue task got a fresh notification (and the 1-day-overdue email)
    // up to 24x per day. The marker is the day's own notification row —
    // (user, type, entity_id, created date) — checked once per tenant below.
    let alreadyReminded = 0;

    // tasks, tenant_members, contacts and notifications all enforce plain
    // tenant_isolation with no super-admin branch, so this job has to run its
    // body once per tenant — see lib/cron/tenant-scope.ts. `users` is the global
    // identity table (no tenant_id column) and is matched by id, not filtered.
    const sweep = await sweepTenants('cron/task-reminders', async (tenantId) => {
      const fetchDuePage = (cursor: TaskCursor | null) => db.select({
        id: tasks.id,
        title: tasks.title,
        dueDate: tasks.dueDate,
        tenantId: tasks.tenantId,
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
        contactFirst: contacts.firstName,
        contactLast: contacts.lastName,
      })
      .from(tasks)
      .innerJoin(tenantMembers, and(
        eq(tenantMembers.tenantId, tasks.tenantId),
        eq(tenantMembers.userId, tasks.assignedTo),
        eq(tenantMembers.status, 'active')
      ))
      .innerJoin(users, eq(users.id, tasks.assignedTo))
      .leftJoin(contacts, and(
        eq(contacts.id, tasks.contactId),
        eq(contacts.tenantId, tenantId)
      ))
      .where(and(
        eq(tasks.tenantId, tenantId),
        eq(tasks.completed, false),
        isNull(tasks.deletedAt),
        gte(tasks.dueDate, dayStart),
        lt(tasks.dueDate, nextDayStart),
        cursorCond(cursor),
      ))
      .orderBy(asc(tasks.dueDate), asc(tasks.id))
      .limit(PAGE_SIZE);

      const fetchOverduePage = (cursor: TaskCursor | null) => db.select({
        id: tasks.id,
        title: tasks.title,
        dueDate: tasks.dueDate,
        tenantId: tasks.tenantId,
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
      })
      .from(tasks)
      .innerJoin(tenantMembers, and(
        eq(tenantMembers.tenantId, tasks.tenantId),
        eq(tenantMembers.userId, tasks.assignedTo),
        eq(tenantMembers.status, 'active')
      ))
      .innerJoin(users, eq(users.id, tasks.assignedTo))
      .where(and(
        eq(tasks.tenantId, tenantId),
        eq(tasks.completed, false),
        isNull(tasks.deletedAt),
        gte(tasks.dueDate, threeDaysAgoStart),
        lt(tasks.dueDate, dayStart),
        cursorCond(cursor),
      ))
      .orderBy(asc(tasks.dueDate), asc(tasks.id))
      .limit(PAGE_SIZE);

      const firstDue = await fetchDuePage(null);
      const firstOverdue = await fetchOverduePage(null);
      dueTodayCount += firstDue.length;
      overdueCount += firstOverdue.length;

      // #2224 dedupe marker lookup: which (user, type, task) reminders already
      // exist FOR TODAY in this tenant. `createNotification` writes entity_type
      // and entity_id into the jsonb `metadata` column (GIN-indexed), so an
      // existence check needs no schema change. Same task on the next calendar
      // day misses this filter and is reminded again — one reminder per day.
      const remindedKeys = new Set<string>();
      if (firstDue.length + firstOverdue.length > 0) {
        const remindedToday = await db.select({
          userId: notifications.userId,
          type: notifications.type,
          entityId: sql<string>`${notifications.metadata}->>'entity_id'`,
        })
        .from(notifications)
        .where(and(
          eq(notifications.tenantId, tenantId),
          inArray(notifications.type, ['task_due', 'task_overdue']),
          sql`${notifications.metadata}->>'entity_type' = 'task'`,
          gte(notifications.createdAt, dayStart),
          lt(notifications.createdAt, nextDayStart),
        ));
        for (const row of remindedToday) {
          remindedKeys.add(`${row.userId}|${row.type}|${row.entityId}`);
        }
      }

      type DueRow = (typeof firstDue)[number];
      type OverdueRow = (typeof firstOverdue)[number];

      const processDue = async (batch: readonly DueRow[]) => {
        // Send in-app notifications for due today
        await Promise.allSettled(batch.map(async (task) => {
          const marker = `${task.userId}|task_due|${task.id}`;
          if (remindedKeys.has(marker)) { alreadyReminded++; return; }
          // createNotification() reports a failed write by RETURNING FALSE, not by
          // throwing — after its retry is exhausted it only logs. Counting the
          // result rather than the attempt is what keeps this response honest: the
          // chk_notifications_type drift made it say `notified:4` for a run that
          // inserted zero rows (#58).
          if (await createNotification({
            userId: task.userId, tenantId: task.tenantId, type: 'task_due',
            title: `Task due today: ${task.title}`,
            body: task.contactFirst ? `Contact: ${task.contactFirst} ${task.contactLast}` : undefined,
            entity_type: 'task', entity_id: task.id,
          })) { notified++; remindedKeys.add(marker); } else notifyFailed++;
        }));
      };

      const processOverdue = async (batch: readonly OverdueRow[]) => {
        // Send in-app notifications + email for overdue
        await Promise.allSettled(batch.map(async (task) => {
          if (!task.dueDate) return;
          const marker = `${task.userId}|task_overdue|${task.id}`;
          if (remindedKeys.has(marker)) { alreadyReminded++; return; }
          const daysOverdue = Math.floor((Date.now() - new Date(task.dueDate).getTime()) / 86400000);

          if (daysOverdue === 1 && task.email) {
            const dueStr = new Date(task.dueDate).toISOString().split('T')[0];
            const emailResult = await sendEmail({
              to: task.email, tenantId: task.tenantId,
              subject: `Overdue task: ${task.title}`,
              html: renderEmailLayout({ bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px"><h3 style="color:#dc2626">Task overdue: ${escapeHtml(String(task.title))}</h3><p style="color:#6b7280">This task was due ${dueStr} and is now overdue.</p><a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/tasks" style="display:inline-block;background:#7c3aed;color:#fff;padding:10px 24px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">View Tasks →</a></div>`, title: `Task overdue: ${escapeHtml(String(task.title))}` }),
              text: `Task overdue: ${task.title} (due ${dueStr}). View: ${process.env.NEXT_PUBLIC_APP_URL}/tenant/tasks`,
            });
            if (!emailResult.success) {
              emailFailed++;
              void logError({ error: new Error(`Task-reminders email rejected: ${emailResult.error ?? 'provider failure'}`), context: 'cron/task-reminders overdue email' });
              return;
            }
          }

          const overdueDelivered = await createNotification({
            userId: task.userId, tenantId: task.tenantId, type: 'task_overdue',
            title: `Overdue task (${daysOverdue}d): ${task.title}`,
            entity_type: 'task', entity_id: task.id,
          });
          if (overdueDelivered) { notified++; remindedKeys.add(marker); } else notifyFailed++;
        }));
      };

      // Drain both buckets page by page. The first pages were fetched above
      // (they gate the marker lookup); each full page advances the keyset
      // cursor to its last row and the next page continues strictly after
      // it. A short page is the end of the bucket.
      let dueBatch = firstDue;
      let dueCursor: TaskCursor | null = null;
      for (let page = 0; ; page += 1) {
        if (page > MAX_PAGES_PER_BUCKET) throw new Error(`task-reminders: due-today paging exceeded ${MAX_PAGES_PER_BUCKET} pages for tenant ${tenantId}`);
        await processDue(dueBatch);
        if (dueBatch.length < PAGE_SIZE) break;
        dueCursor = nextCursor(dueBatch);
        dueBatch = await fetchDuePage(dueCursor);
        dueTodayCount += dueBatch.length;
      }

      let overdueBatch = firstOverdue;
      for (let page = 0; ; page += 1) {
        if (page > MAX_PAGES_PER_BUCKET) throw new Error(`task-reminders: overdue paging exceeded ${MAX_PAGES_PER_BUCKET} pages for tenant ${tenantId}`);
        await processOverdue(overdueBatch);
        if (overdueBatch.length < PAGE_SIZE) break;
        overdueBatch = await fetchOverduePage(nextCursor(overdueBatch));
        overdueCount += overdueBatch.length;
      }
    });

    return NextResponse.json({
      // Notifying IS this job's purpose, so an undeliverable notification is a
      // failed run — reporting ok:true there is how a green cron that reached
      // nobody kept hiding (#51, #58).
      ok: sweep.failed.length === 0 && notifyFailed === 0 && emailFailed === 0,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      due_today: dueTodayCount,
      overdue: overdueCount,
      notified,
      notify_failed: notifyFailed,
      email_failed: emailFailed,
      // #2224: how many task/day reminder pairs the dedupe marker suppressed on
      // this run — the hourly no-op path. Healthy value on repeat runs is
      // due_today + overdue here and notified: 0.
      already_reminded: alreadyReminded,
    });


  } catch (err) {
    void logError({ error: err, context: 'cron/task-reminders' });
    return apiError(err);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('task-reminders', cronRouteHandler);
