/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { db } from '@/drizzle/db';
import { escapeLike } from '@/lib/api/sanitize-like';
import { notifications, tenantMembers, users } from '@/drizzle/schema';
import { logger } from '@/lib/logger';
import { eq, and, ne, sql, ilike, or } from 'drizzle-orm';
import { withTenantContext } from '@/lib/db/rls';
import { channelEnabled, matrixFromPrefs } from './notifications/preferences';

/**
 * The one copy of the notification vocabulary. Declared as a runtime tuple for
 * the same reason as NOTIFICATION_ENTITY_TYPES below: a test can enumerate it
 * instead of restating it.
 *
 * `info` is a member because it is the column default — a raw insert that omits
 * `type` lands on it — even though no caller names it explicitly.
 *
 * tests/unit/notification-type-vocabulary.test.ts pins this tuple against
 * chk_notifications_type, which is what the drift below is prevented by.
 */
export const NOTIFICATION_TYPES = [
  'info',
  'task_assigned',    'task_due',        'task_overdue',
  'deal_stage',       'deal_assigned',   'deal_won',
  'contact_assigned', 'mention',
  'invite_accepted',  'team_joined',
  'limit_warning',    'trial_expiring',
  'lead_warming',
  'sla_breach',       'sla_escalation',
  'contract_renewal', 'subscription_renewal',
  'ai_followup_sent',
  'system',
] as const;

/**
 * WHY 0101 EXISTS — this union used to be 19 members while chk_notifications_type
 * (added in 0050, when only four notification kinds existed) still allowed just
 * ('info','mention','deal_stage','deal_won'). Every other type failed with
 * check_violation, and because createNotification reports failure by returning
 * false rather than throwing, callers counted those writes as delivered: task
 * reminders logged `notified:4` while `notifications` held zero rows in pre-prod.
 * The constraint now matches this tuple exactly.
 */
export type NotificationType = typeof NOTIFICATION_TYPES[number];

/**
 * Every entity a notification can point at. Declared as a runtime tuple rather
 * than a bare type union so tests (and any future UI) can enumerate the members
 * instead of restating them — a new member added here without a matching entry
 * in ENTITY_LINK_BUILDERS is a compile error, not a silent 404.
 */
export const NOTIFICATION_ENTITY_TYPES = [
  'contact',
  'deal',
  'task',
  'company',
  'lead',
  'sequence',
  'ticket',
  'contract',
  'subscription',
] as const;

export type NotificationEntityType = typeof NOTIFICATION_ENTITY_TYPES[number];

/**
 * Single source of truth for notification deep links. This used to be three
 * identical inline literals (createNotification, notifyTenantMembers, and
 * notifyTenantMembers' retry path), which is exactly how `sequence` came to
 * point at a detail page that does not exist.
 *
 * Every route below is backed by a real page file:
 *   contact      -> app/tenant/contacts/[id]/page.tsx
 *   deal         -> app/tenant/deals/[id]/page.tsx
 *   task         -> app/tenant/tasks/page.tsx       (list route, see note)
 *   company      -> app/tenant/companies/[id]/page.tsx
 *   lead         -> app/tenant/leads/[id]/page.tsx
 *   sequence     -> app/tenant/sequences/page.tsx   (list route, see note)
 *   ticket       -> app/tenant/tickets/[id]/page.tsx
 *   contract     -> app/tenant/contracts/[id]/page.tsx
 *   subscription -> app/tenant/subscriptions/[id]/page.tsx
 *
 * `task` and `sequence` deliberately drop the id: neither has a per-record page
 * reachable from a notification, so linking to the list beats a 404.
 */
const ENTITY_LINK_BUILDERS: Record<NotificationEntityType, (entityId: string) => string> = {
  contact:      (entityId) => `/tenant/contacts/${entityId}`,
  deal:         (entityId) => `/tenant/deals/${entityId}`,
  task:         () => `/tenant/tasks`,
  company:      (entityId) => `/tenant/companies/${entityId}`,
  lead:         (entityId) => `/tenant/leads/${entityId}`,
  sequence:     () => `/tenant/sequences`,
  ticket:       (entityId) => `/tenant/tickets/${entityId}`,
  contract:     (entityId) => `/tenant/contracts/${entityId}`,
  subscription: (entityId) => `/tenant/subscriptions/${entityId}`,
};

/**
 * Derive the in-app deep link for an entity reference, or null when the entity
 * type is not one we know how to route to.
 */
export function deriveEntityLink(entityType: string, entityId: string): string | null {
  const build = ENTITY_LINK_BUILDERS[entityType as NotificationEntityType];
  return build ? build(entityId) : null;
}

/**
 * Best-effort realtime push for a just-committed notification. Isolated in its
 * own try/catch so a realtime problem can never surface as a notification
 * failure, and imported lazily so client bundles never pull ioredis in.
 */
async function pushNotification(
  tenantId: string,
  userId: string,
  notification: { title: string; body?: string; link: string | null; type: string },
): Promise<void> {
  try {
    const { publishNewNotification } = await import('@/lib/realtime/publish');
    await publishNewNotification(tenantId, userId, notification);
  } catch (err) {
    // Realtime is optional; the notification row is already persisted. #4512: log it (ids/type only, no content).
    logger.warn('[notifications] realtime push failed', { tenantId, userId, type: notification.type, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * #4087: resolve the recipient's in_app preference before writing a row.
 * Missing rows and unmapped types keep the historical "deliver" behaviour, so
 * this is a no-op for tenants that never touched the preference UI.
 */
async function inAppEnabled(tenantId: string, userId: string, type: string): Promise<boolean> {
  try {
    const rows = await withTenantContext(tenantId, userId, (tx) =>
      tx.select({ notificationPrefs: tenantMembers.notificationPrefs })
        .from(tenantMembers)
        .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.tenantId, tenantId))));
    const prefs = (rows as { notificationPrefs?: unknown }[] | undefined)?.[0]?.notificationPrefs;
    return channelEnabled(matrixFromPrefs(prefs), type, 'in_app');
  } catch (err) {
    logger.warn('[notifications] preference read failed — defaulting to deliver', { tenantId, userId, type, error: err instanceof Error ? err.message : String(err) }); // #4512: was silent
    return true;
  }
}

export async function createNotification(opts: {
  userId: string;
  tenantId: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  /** Structured entity reference — enables deep-linking from notification list */
  entity_type?: NotificationEntityType;
  entity_id?: string;
 
 
  metadata?: Record<string, unknown>;
}): Promise<boolean> {
  // Enriched metadata and the derived link are computed ONCE, outside the try,
  // so the retry path below writes the same row as the first attempt. It used to
  // recompute neither, silently dropping the deep link and the entity reference
  // from any notification that only succeeded on retry.
  //
  // Spread rather than reuse: assigning into `opts.metadata` directly would
  // mutate the caller's own object as a side effect.
 
 
  const meta: Record<string, unknown> = { ...(opts.metadata ?? {}) };
  if (opts.entity_type) meta['entity_type'] = opts.entity_type;
  if (opts.entity_id)   meta['entity_id']   = opts.entity_id;

  let link = opts.link ?? null;
  if (!link && opts.entity_type && opts.entity_id) {
    link = deriveEntityLink(opts.entity_type, opts.entity_id);
  }

  if (!await inAppEnabled(opts.tenantId, opts.userId, opts.type)) return true;

  try {
    await withTenantContext(opts.tenantId, opts.userId, async (tx) => {
      await tx.insert(notifications).values({
        userId: opts.userId,
        tenantId: opts.tenantId,
        type: opts.type,
        title: opts.title.slice(0, 200),
        body: opts.body?.slice(0, 500) ?? '',
        link: link,
        metadata: meta,
      });
    });

    // Push to any connected socket (#644). Deliberately after the commit and
    // never awaited into the failure path: the row is the source of truth, the
    // push is a convenience, and the client polls as a fallback.
    void pushNotification(opts.tenantId, opts.userId, {
      title: opts.title,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      link,
      type: opts.type,
    });
    return true;
  } catch (_err) {
    // Retry once after a short delay
    try {
      await new Promise(r => setTimeout(r, 200));
      await withTenantContext(opts.tenantId, opts.userId, async (tx) => {
        await tx.insert(notifications).values({
          userId: opts.userId,
          tenantId: opts.tenantId,
          type: opts.type,
          title: opts.title.slice(0, 200),
          body: opts.body?.slice(0, 500) ?? '',
          link,
          metadata: meta,
        });
      });
      // Parity with the first-attempt path: still push over realtime once the
      // retry commits, otherwise a notification that only lands on retry never
      // reaches a connected socket. (#661)
      void pushNotification(opts.tenantId, opts.userId, {
        title: opts.title,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        link,
        type: opts.type,
      });
      return true;
    } catch (retryErr) {
      // #661: delivery failed after a retry. We log it (so it is never fully
      // silent) AND signal failure to the caller via the return value so
      // delivery-critical flows (invites, security alerts) can react — e.g.
      // surface a warning or fall back to email. Fire-and-forget callers that
      // ignore the result keep their previous behavior.
      logger.error('[notifications] Failed to create notification (retry exhausted)', {
        type: opts.type,
        userId: opts.userId,
        tenantId: opts.tenantId,
        title: opts.title?.slice(0, 100),
        error: retryErr instanceof Error ? retryErr.message : String(retryErr),
      });
      return false;
    }
  }
}

// Notify all members of a tenant (except excludeUserId)
export async function notifyTenantMembers(opts: {
  tenantId: string;
  excludeUserId?: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  entity_type?: NotificationEntityType;
  entity_id?: string;
}): Promise<boolean> {
  try {
    const filters = [
      eq(tenantMembers.tenantId, opts.tenantId),
      eq(tenantMembers.status, 'active')
    ];
    if (opts.excludeUserId) {
      filters.push(ne(tenantMembers.userId, opts.excludeUserId));
    }

    const allMembers = await db.select({ userId: tenantMembers.userId, notificationPrefs: tenantMembers.notificationPrefs })
      .from(tenantMembers)
      .where(and(...filters));
    const members = allMembers.filter((m) =>
      channelEnabled(matrixFromPrefs(m.notificationPrefs), opts.type, 'in_app'));

    if (!members.length) return true;

    // Build entity metadata
 
 
    const meta: Record<string, unknown> = {};
    if (opts.entity_type) meta['entity_type'] = opts.entity_type;
    if (opts.entity_id)   meta['entity_id']   = opts.entity_id;

    // Auto-derive link from entity if not explicitly provided
    let resolvedLink = opts.link ?? null;
    if (!resolvedLink && opts.entity_type && opts.entity_id) {
      resolvedLink = deriveEntityLink(opts.entity_type, opts.entity_id);
    }

    const metaJson = meta;
    const notificationValues = members.map(m => ({
      userId: m.userId,
      tenantId: opts.tenantId,
      type: opts.type,
      title: opts.title.slice(0, 200),
      body: opts.body?.slice(0, 500) ?? '',
      link: resolvedLink,
      metadata: metaJson,
    }));

    await withTenantContext(opts.tenantId, members[0]!.userId, async (tx) => {
      await tx.insert(notifications).values(notificationValues);
    });

    // #661: push over realtime to each recipient. Previously a broadcast only
    // ever hit the DB, so connected clients relied on polling and never got a
    // live update. Best-effort per pushNotification's own isolation.
    for (const m of members) {
      void pushNotification(opts.tenantId, m.userId, {
        title: opts.title,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        link: resolvedLink,
        type: opts.type,
      });
    }
    return true;
  } catch (_err) {
    // Retry once after a short delay
    try {
      await new Promise(r => setTimeout(r, 200));
      const retryAll = await db.select({ userId: tenantMembers.userId, notificationPrefs: tenantMembers.notificationPrefs })
        .from(tenantMembers)
        .where(and(
          eq(tenantMembers.tenantId, opts.tenantId),
          eq(tenantMembers.status, 'active'),
          ...(opts.excludeUserId ? [ne(tenantMembers.userId, opts.excludeUserId)] : []),
        ));
      const retryMembers = retryAll.filter((m) =>
        channelEnabled(matrixFromPrefs(m.notificationPrefs), opts.type, 'in_app'));
      if (retryMembers.length) {
        const retryMeta: Record<string, unknown> = {};
        if (opts.entity_type) retryMeta['entity_type'] = opts.entity_type;
        if (opts.entity_id)   retryMeta['entity_id']   = opts.entity_id;
        let resolvedLink = opts.link ?? null;
        if (!resolvedLink && opts.entity_type && opts.entity_id) {
          resolvedLink = deriveEntityLink(opts.entity_type, opts.entity_id);
        }
        const retryValues = retryMembers.map(m => ({
          userId: m.userId,
          tenantId: opts.tenantId,
          type: opts.type,
          title: opts.title.slice(0, 200),
          body: opts.body?.slice(0, 500) ?? '',
          link: resolvedLink,
          metadata: retryMeta,
        }));
        await withTenantContext(opts.tenantId, retryMembers[0]!.userId, async (tx) => {
          await tx.insert(notifications).values(retryValues);
        });
        for (const m of retryMembers) {
          void pushNotification(opts.tenantId, m.userId, {
            title: opts.title,
            ...(opts.body !== undefined ? { body: opts.body } : {}),
            link: resolvedLink,
            type: opts.type,
          });
        }
      }
      return true;
    } catch (retryErr) {
      logger.error('[notifications] Failed to notify tenant members (retry exhausted)', {
        tenantId: opts.tenantId,
        type: opts.type,
        error: retryErr instanceof Error ? retryErr.message : String(retryErr),
      });
      return false;
    }
  }
}

// Parse @mentions from text and notify mentioned users
export async function processMentions(text: string, tenantId: string, authorId: string, link?: string) {
  const usernames = [...new Set((text.match(/@(\w+)/g) ?? []).map((m) => m.slice(1)))].slice(0, 20);
  if (usernames.length === 0) return;

  const matches = usernames.flatMap((username) => [
    ilike(users.fullName, `%${escapeLike(username)}%`),
    ilike(users.email, `${escapeLike(username)}@%`),
    sql`split_part(${users.email}, '@', 1) = ${username}`,
  ]);
  const matched = await db.select({ id: users.id })
    .from(users)
    .innerJoin(tenantMembers, eq(tenantMembers.userId, users.id))
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.status, 'active'),
      ne(users.id, authorId),
      or(...matches),
    ))
    .limit(20);

  for (const user of matched) {
    try {
      await createNotification({
        userId: user.id, tenantId, type: 'mention',
        title: `You were mentioned`,
        body: text.slice(0, 150),
        link,
      });
    } catch (err) {
      logger.error('[mentions] Failed to notify', { error: err instanceof Error ? err.message : String(err), tenantId });
    }
  }
}
