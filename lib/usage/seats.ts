/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Seat admission (finder3 #9), decided inside the caller's write transaction
 * under the tenant row lock, so concurrent invites/accepts/creates serialise.
 *
 * `checkLimit(ctx, 'users')` is a pre-flight: it counts active members only and
 * takes no lock. A 3-seat workspace with 2 members could send 40 invitations
 * (each saw 2 active) and end with 42 seats; accept-invite and
 * `POST /api/tenant/members` never checked at all.
 *
 *  - Sending an invitation or creating a member reserves a seat: active members
 *    plus unexpired pending invitations (other than one for the same email,
 *    which a re-send replaces) plus this one must fit.
 *  - Accepting an invitation uses the seat it reserved: active members plus
 *    this one must fit. Pending invitations are not counted here, so invitations
 *    over-issued before this fix are admitted first come, first served until the
 *    plan is full, instead of blocking everyone.
 */
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { invitations, plans, tenantMembers, tenants } from '@/drizzle/schema';
import { lockTenantRow } from '@/lib/db/tenant-lock';
import type { RlsTransaction } from '@/lib/db/rls';

export type SeatAdmission =
  | { admitted: true }
  | { admitted: false; limit: number; actual: number };

/** Plan `max_users`, with null / negative / non-numeric meaning unlimited (as tracker.ts). */
function seatLimit(raw: unknown): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function admitSeat(
  tx: RlsTransaction,
  tenantId: string,
  opts: { countPendingInvites: boolean; excludeInviteEmail?: string },
): Promise<SeatAdmission> {
  await lockTenantRow(tx, tenantId);

  const [plan] = await tx
    .select({ maxUsers: plans.maxUsers })
    .from(tenants)
    .innerJoin(plans, eq(plans.id, tenants.planId))
    .where(eq(tenants.id, tenantId))
    .limit(1);
  const limit = seatLimit(plan?.maxUsers);
  if (limit == null) return { admitted: true };

  const [active] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tenantMembers)
    .where(and(
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.status, 'active'),
      isNull(tenantMembers.deletedAt),
    ));
  let used = Number(active?.n ?? 0);

  if (opts.countPendingInvites) {
    const [pending] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(invitations)
      .where(and(
        eq(invitations.tenantId, tenantId),
        isNull(invitations.acceptedAt),
        isNull(invitations.deletedAt),
        gt(invitations.expiresAt, new Date()),
        ...(opts.excludeInviteEmail ? [ne(sql`lower(${invitations.email})`, opts.excludeInviteEmail.toLowerCase())] : []),
      ));
    used += Number(pending?.n ?? 0);
  }

  const actual = used + 1;
  return actual > limit ? { admitted: false, limit, actual } : { admitted: true };
}
