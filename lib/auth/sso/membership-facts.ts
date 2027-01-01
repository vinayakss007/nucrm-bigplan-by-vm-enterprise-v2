/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The membership facts `decideSsoLogin` needs (finder3 #1), read inside the
 * caller's pre-auth transaction: the user's live row in the provider's tenant
 * and how many other workspaces they are an active member of.
 */
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { tenantMembers } from '@/drizzle/schema/core';
import type { RlsTransaction } from '@/lib/db/rls';

export async function readSsoMembershipFacts(
  tx: RlsTransaction,
  userId: string,
  tenantId: string,
): Promise<{ member: { id: string; status: string } | null; otherActiveMemberships: number }> {
  const [member] = await tx
    .select({ id: tenantMembers.id, status: tenantMembers.status })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.userId, userId),
      isNull(tenantMembers.deletedAt),
    ))
    .limit(1);
  const [others] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.userId, userId),
      ne(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.status, 'active'),
      isNull(tenantMembers.deletedAt),
    ));
  return { member: member ?? null, otherActiveMemberships: Number(others?.n ?? 0) };
}
