/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Mailbox connection storage (#4762).
 *
 * Tokens live in `integrations.config` for the same reason calendar sync's do:
 * that table is already the per-tenant credential store, one row per provider
 * type, and the disconnect path just deactivates it.
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import { withTenantDb } from '@/lib/db';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { integrations } from '@/drizzle/schema';
import type { MailboxTokens } from './types';
import { canManageMailbox, mailboxOwnerId } from './mailbox-owner';

export const GMAIL_INTEGRATION_TYPE = 'gmail';
export const OUTLOOK_MAIL_INTEGRATION_TYPE = 'outlook_mail';

export interface MailboxConfig {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  emailAddress?: string;
  syncEnabled?: boolean;
  lastSyncAt?: string;
  historyId?: string;
  deltaLink?: string;
  /** The member who connected the mailbox (finder4 #5). Absent on older rows. */
  connectedBy?: string;
}

export async function getMailboxIntegration(tenantId: string, type: string) {
  return withTenantDb(tenantId, NO_USER_SENTINEL, async (db) => {
    const [row] = await db
      .select()
      .from(integrations)
      .where(and(
        eq(integrations.tenantId, tenantId),
        eq(integrations.type, type),
        eq(integrations.isActive, true),
        isNull(integrations.deletedAt),
      ))
      .limit(1);
    return row ?? null;
  });
}

/**
 * Store a freshly connected mailbox (finder4 #5).
 *
 * Refuses (`'forbidden'`) when another member's mailbox of this type is
 * active and the caller is not an admin. The same member reconnecting keeps
 * the row. A different member (after a disconnect, or an admin replacing it)
 * gets a new row and the old one is retired, so the earlier owner's synced
 * threads stay on the old mailbox id and never become the new owner's.
 */
export async function saveMailboxIntegration(
  tenantId: string,
  userId: string,
  type: string,
  name: string,
  tokens: MailboxTokens,
  opts: { isAdmin: boolean },
): Promise<'saved' | 'forbidden'> {
  const config: MailboxConfig = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt?.toISOString(),
    emailAddress: tokens.emailAddress,
    syncEnabled: true,
    connectedBy: userId,
  };

  return withTenantDb(tenantId, userId, async (tx) => {
    const [existing] = await tx
      .select({ id: integrations.id, config: integrations.config, isActive: integrations.isActive })
      .from(integrations)
      .where(and(
        eq(integrations.tenantId, tenantId),
        eq(integrations.type, type),
        isNull(integrations.deletedAt),
      ))
      // An active row wins over a disconnected one, so its owner is the one checked.
      .orderBy(desc(integrations.isActive))
      .limit(1);

    if (existing && !canManageMailbox({ userId, isAdmin: opts.isAdmin, isSuperAdmin: false }, existing)) {
      return 'forbidden';
    }

    if (existing && mailboxOwnerId(existing.config) === userId) {
      await tx.update(integrations)
        .set({ config, isActive: true, updatedAt: new Date() })
        .where(eq(integrations.id, existing.id));
      return 'saved';
    }

    if (existing) {
      const now = new Date();
      await tx.update(integrations)
        .set({ isActive: false, deletedAt: now, updatedAt: now })
        .where(eq(integrations.id, existing.id));
    }
    await tx.insert(integrations).values({
      tenantId,
      userId,
      type,
      name,
      config,
      isActive: true,
    });
    return 'saved';
  });
}

export async function disconnectMailbox(tenantId: string, type: string): Promise<void> {
  await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) => {
    await tx.update(integrations)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(
        eq(integrations.tenantId, tenantId),
        eq(integrations.type, type),
        isNull(integrations.deletedAt),
      ));
  });
}
