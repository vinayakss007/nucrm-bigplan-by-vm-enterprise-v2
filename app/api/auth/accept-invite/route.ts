/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { checkRateLimit } from '@/lib/rate-limit';
import { cookies } from 'next/headers';
import { clearSessionCookie, createToken, getCurrentUserForToken, hashToken, setSessionCookie } from '@/lib/auth/session';
import { invitations, tenants, users, roles, tenantMembers, sessions } from '@/drizzle/schema';
import { eq, and, gt, isNull, sql } from 'drizzle-orm';
import { withTenantContext, withUserContext } from '@/lib/db/rls';
import { loginRequiresTwoFactorEnrollment } from '@/lib/auth/two-factor-policy';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_ENROLLMENT_SESSION_DAYS, TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';
import { withPortalLookupContext } from '@/lib/db/portal-lookup-context';
import { inviteRoleCeilingDenial, readInviterAuthority } from '@/lib/auth/invite-role-ceiling';
import { limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { admitSeat } from '@/lib/usage/seats';

const schema = z.object({ token: z.string().min(1) });

export async function POST(request: NextRequest) {
  try {
    // Get current user from session
    const cookieStore = await cookies();
    const token = cookieStore.get('nucrm_session')?.value;
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    // #2216: require a live sessions row, not just a valid JWT signature.
    const session = await getCurrentUserForToken(token);
    if (!session) return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    const userId = session.id;

    const limited = await checkRateLimit(request, { action: 'accept-invite', max: 10, windowMinutes: 15 });
    if (limited) return limited;

    const body = await readJsonBody(request);
    const validated = validateBody(schema, body);
    if (validated instanceof NextResponse) return validated;
    const { token: inviteToken } = validated.data;

    // #3182: `invitations` has one shipped policy, 0037's `tenant_isolation`
    // FOR ALL, and it compares `tenant_id` to `app.current_tenant` — a value this
    // request does not have, because finding it IS the query. Read on the
    // contextless pool it matched nothing and the route answered 404 for a live
    // invitation: acceptance was unreachable, not merely wrong. So the read runs
    // under the credential arm 0133 adds for exactly this lookup — SELECT-only,
    // keyed on the token the caller presented, never on a tenant it names. The
    // tenant-scoped half below is a separate context, which is what keeps the
    // narrow read narrow (`lib/db/portal-lookup-context.ts:126`).
    const inv = await withPortalLookupContext({ accessToken: inviteToken }, (tx) =>
      tx
        .select({
          id: invitations.id,
          tenantId: invitations.tenantId,
          email: invitations.email,
          roleSlug: invitations.roleSlug,
          invitedBy: invitations.invitedBy,
          tenantName: tenants.name,
        })
        .from(invitations)
        .innerJoin(tenants, eq(tenants.id, invitations.tenantId))
        .where(and(
          eq(invitations.token, inviteToken),
          isNull(invitations.acceptedAt),
          isNull(invitations.deletedAt),
          gt(invitations.expiresAt, new Date())
        ))
        .then(res => res[0]));

    if (!inv) return NextResponse.json({ error: 'Invitation not found or expired' }, { status: 404 });

    // #3182, second half: the writes below were no better off. A transaction
    // handle carries no GUCs of its own (#2446), so `tx.insert(tenantMembers)`
    // raised 42501 and `tx.update(invitations).set({ acceptedAt })` matched zero
    // rows without an error — an accepted invitation that stays live forever. The
    // `users` read belongs in this context too: `users_read_self` keys on
    // `app.current_user`, which is the other half of what `withTenantContext`
    // sets, and that is why the identity is the real session user rather than
    // `NO_USER_SENTINEL`. The email check returns as data and is answered outside,
    // the #2446 rule that no branch may reply while the transaction still holds a
    // half-done join.
    type Outcome =
      | 'email_mismatch'
      | { refused: string }
      | { seatLimit: number; seatActual: number }
      | { totpEnabled: boolean | null; isSuperAdmin: boolean | null };
    const outcome = await withTenantContext(inv.tenantId, userId, async (tx): Promise<Outcome> => {
      const user = await tx.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { email: true, totpEnabled: true, isSuperAdmin: true }
      });

      if (!user || user.email.toLowerCase() !== inv.email.toLowerCase()) return 'email_mismatch';

      // Find role
      const role = await tx.query.roles.findFirst({
        where: and(
          eq(roles.tenantId, inv.tenantId),
          eq(roles.slug, inv.roleSlug)
        ),
        columns: { id: true, permissions: true }
      });

      // finder3 #5: re-check the role ceiling against the inviter's role NOW. A
      // manager's admin invitation from before this fix, or one sent by someone
      // since demoted or removed, does not grant more than they could today.
      const inviter = await readInviterAuthority(tx, inv.tenantId, inv.invitedBy);
      if (!inviter) {
        return { refused: 'The person who invited you no longer has access to this workspace. Ask an admin to invite you again.' };
      }
      const ceiling = inviteRoleCeilingDenial(inviter, { slug: inv.roleSlug, permissions: role?.permissions });
      if (ceiling) {
        return { refused: 'This invitation grants a role its sender can no longer give. Ask an admin to invite you again.' };
      }
      // An admin removed this member: only an admin's invitation brings them back.
      const [prior] = await tx
        .select({ status: tenantMembers.status })
        .from(tenantMembers)
        .where(and(
          eq(tenantMembers.tenantId, inv.tenantId),
          eq(tenantMembers.userId, userId),
          isNull(tenantMembers.deletedAt),
        ))
        .limit(1);
      if (prior?.status === 'removed' && !inviter.isAdmin) {
        return { refused: 'Your access to this workspace was removed. Only an admin can invite you back.' };
      }
      // finder3 #9: accepting takes a seat, so check it here (after the role
      // ceiling), under the tenant row lock and in the transaction that writes the
      // membership. An already-active member re-accepting takes no new seat.
      if (prior?.status !== 'active' && limitsEnforce({ isSuperAdmin: user.isSuperAdmin === true, tenantId: inv.tenantId })) {
        const seat = await admitSeat(tx, inv.tenantId, { countPendingInvites: false });
        if (!seat.admitted) return { seatLimit: seat.limit, seatActual: seat.actual };
      }

      // Upsert tenant member
      await tx.insert(tenantMembers)
        .values({
          tenantId: inv.tenantId,
          userId: userId,
          roleSlug: inv.roleSlug,
          roleId: role?.id || null,
          status: 'active',
          invitedBy: inv.invitedBy,
          joinedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [tenantMembers.tenantId, tenantMembers.userId],
          targetWhere: sql`${tenantMembers.deletedAt} IS NULL`,
          set: {
            roleSlug: inv.roleSlug,
            roleId: role?.id || null,
            status: 'active',
            joinedAt: new Date(),
            updatedAt: new Date(),
          }
        });

      // Mark invitation as accepted
      await tx.update(invitations)
        .set({ acceptedAt: new Date() })
        .where(eq(invitations.id, inv.id));

      // Update user's last tenant
      await tx.update(users)
        .set({ lastTenantId: inv.tenantId })
        .where(eq(users.id, userId));

      // Update tenant user count
      const memberCount = await tx
        .select({ count: sql`count(*)` })
        .from(tenantMembers)
        .where(and(
          eq(tenantMembers.tenantId, inv.tenantId),
          eq(tenantMembers.status, 'active')
        ))
        .then(res => Number(res[0]?.count || 0));

      await tx.update(tenants)
        .set({ currentUsers: memberCount })
        .where(eq(tenants.id, inv.tenantId));

      return { totpEnabled: user.totpEnabled, isSuperAdmin: user.isSuperAdmin };
    });

    if (outcome === 'email_mismatch') {
      return NextResponse.json({ error: 'This invitation is for a different email address' }, { status: 403 });
    }
    if ('refused' in outcome) {
      return NextResponse.json({ error: outcome.refused }, { status: 403 });
    }
    if ('seatLimit' in outcome) {
      return planLimitReachedResponse('users', outcome.seatLimit, outcome.seatActual);
    }

    // #5303: accepting moved users.last_tenant_id to this workspace, so the
    // session now works in it (requireAuth picks last_tenant_id). If its login
    // policy requires 2FA, the user has none and the grace period is over, a
    // full session here would skip the policy POST_login enforces. Swap this
    // session for an enrollment-only one, the one sign-in would have issued.
    const oldHash = await hashToken(token);
    let enroll: boolean;
    try {
      enroll = await loginRequiresTwoFactorEnrollment({ id: userId, ...outcome });
    } catch (err) {
      // The membership is committed, so a failed policy read must not leave a
      // full session in a workspace whose policy may forbid it (fail closed):
      // end this session; the next sign-in applies the policy.
      await withUserContext(userId, (tx) => tx.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.tokenHash, oldHash))));
      await clearSessionCookie();
      throw err;
    }
    if (enroll) {
      const scoped = await createToken(userId, TWO_FACTOR_ENROLLMENT_SESSION_DAYS, TWO_FACTOR_ENROLLMENT_SCOPE);
      const newHash = await hashToken(scoped);
      await withUserContext(userId, async (tx) => {
        await tx.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.tokenHash, oldHash)));
        await tx.insert(sessions).values({
          userId,
          tokenHash: newHash,
          expiresAt: new Date(Date.now() + TWO_FACTOR_ENROLLMENT_SESSION_DAYS * 24 * 60 * 60 * 1000),
        });
      });
      await setSessionCookie(scoped, TWO_FACTOR_ENROLLMENT_SESSION_DAYS);
      return NextResponse.json({ ok: true, tenant_name: inv.tenantName, requires_2fa_enrollment: true, redirect: TWO_FACTOR_SETUP_PATH });
    }

    return NextResponse.json({ ok: true, tenant_name: inv.tenantName });
 
 
  } catch (err) {
    void logError({ error: err, context: 'auth/accept-invite POST', requestUrl: request.url, requestMethod: request.method });
    return apiError(err);
  }
}
