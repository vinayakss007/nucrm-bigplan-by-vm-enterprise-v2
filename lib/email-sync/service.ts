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
import { and, eq, isNull } from 'drizzle-orm';
import { withTenantDb } from '@/lib/db';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { integrations } from '@/drizzle/schema';
import type { MailboxTokens } from './types';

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

export async function saveMailboxIntegration(
  tenantId: string,
  userId: string,
  type: string,
  name: string,
  tokens: MailboxTokens,
): Promise<void> {
  const config: MailboxConfig = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt?.toISOString(),
    emailAddress: tokens.emailAddress,
    syncEnabled: true,
  };

  await withTenantDb(tenantId, userId, async (tx) => {
    const [existing] = await tx
      .select({ id: integrations.id })
      .from(integrations)
      .where(and(
        eq(integrations.tenantId, tenantId),
        eq(integrations.type, type),
        isNull(integrations.deletedAt),
      ))
      .limit(1);

    if (existing) {
      await tx.update(integrations)
        .set({ config, isActive: true, updatedAt: new Date() })
        .where(eq(integrations.id, existing.id));
    } else {
      await tx.insert(integrations).values({
        tenantId,
        userId,
        type,
        name,
        config,
        isActive: true,
      });
    }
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
