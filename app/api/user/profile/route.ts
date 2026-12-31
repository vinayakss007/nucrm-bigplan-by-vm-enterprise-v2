/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireCsrf } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { users, sessions, ssoSessions } from '@/drizzle/schema';
import { and, eq, sql } from 'drizzle-orm';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateProfileSchema } from '@/lib/api/schemas';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { hashToken, verifyPassword } from '@/lib/auth/session';
import { withTenantContext } from '@/lib/db/rls';
import { getAppUrl } from '@/lib/app-url';
import {
  EMAIL_CHANGE_CONFIRM_PATH, EMAIL_CHANGE_TTL_HOURS, isRecentSsoSession, newPendingEmailChange,
  PENDING_EMAIL_CHANGE_KEY, sendEmailChangeMails, SSO_REAUTH_WINDOW_MINUTES,
} from '@/lib/auth/email-change';

export const PATCH = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const csrf = requireCsrf(request); // #1835: in-handler CSRF defense-in-depth (after auth)
    if (csrf) return csrf;

    const rawBody = await readJsonBody(request);
    const validated = validateBody(updateProfileSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

 
 
    const updates: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date()
    };
    
    if (v.first_name !== undefined) updates.fullName = (v.first_name ?? '').trim();
    if (v.phone !== undefined) updates.phone = v.phone?.trim() || null;
    if (v.timezone !== undefined) updates.timezone = v.timezone;
    if (v.avatar_url !== undefined) updates.avatarUrl = v.avatar_url;
    // last_name / language have no users columns (drizzle .set would emit
    // invalid SQL); fullName is the single name field stored.

    // Email change is auth-sensitive (lib/auth/email-change.ts): the caller
    // re-proves it is the account holder, the change is only recorded as
    // pending, and it applies when the link mailed to the new address is
    // confirmed (POST /api/user/profile/confirm-email). Uniqueness is checked
    // explicitly so a collision is a 409, not a generic 500.
    let pendingEmail: { email: string; token: string; oldEmail: string; fullName: string | null } | null = null;
    if (v.email !== undefined) {
      const newEmail = v.email.trim().toLowerCase();
      const [current] = await db.select({ email: users.email, passwordHash: users.passwordHash, fullName: users.fullName })
        .from(users)
        .where(eq(users.id, ctx.userId))
        .limit(1);

      if (current && newEmail !== current.email.toLowerCase()) {
        const reauth = await reauthenticateForEmailChange(request, ctx, current.passwordHash, v.current_password);
        if (reauth) return reauth;

        const [taken] = await db.select({ id: users.id })
          .from(users)
          .where(eq(users.email, newEmail))
          .limit(1);
        if (taken && taken.id !== ctx.userId) {
          return NextResponse.json(apiFail('EMAIL_IN_USE', 'That email is already in use'), { status: 409 });
        }
        const { token, pending } = newPendingEmailChange(newEmail);
        updates.metadata = sql`jsonb_set(COALESCE(${users.metadata}, '{}'::jsonb), ${`{${PENDING_EMAIL_CHANGE_KEY}}`}::text[], ${JSON.stringify(pending)}::jsonb, true)`;
        pendingEmail = { email: newEmail, token, oldEmail: current.email, fullName: current.fullName };
      }
    }

    if (Object.keys(updates).length <= 1) {
      return NextResponse.json(apiFail('NO_FIELDS_TO_UPDATE', 'No fields to update'), { status: 400 });
    }

    // Optimistic concurrency: reject stale writes
    const expectedUpdatedAt = rawBody?.expectedUpdatedAt ?? rawBody?._updated_at;
    if (expectedUpdatedAt) {
      const guard = await concurrencyGuard(db, users, ctx.userId, null, expectedUpdatedAt);
      if (guard) return guard;
    }

    const [user] = await db.update(users)
      .set(updates)
      .where(eq(users.id, ctx.userId))
      .returning({ 
        id: users.id, 
        email: users.email, 
        full_name: users.fullName, 
        phone: users.phone, 
        timezone: users.timezone 
      });

    if (pendingEmail) {
      const confirmUrl = `${getAppUrl()}${EMAIL_CHANGE_CONFIRM_PATH}?token=${pendingEmail.token}`;
      const { confirmSent } = await sendEmailChangeMails({
        oldEmail: pendingEmail.oldEmail, newEmail: pendingEmail.email, fullName: pendingEmail.fullName, confirmUrl,
      });
      // `user.email` is still the old address: nothing switches until the link is confirmed.
      return NextResponse.json({
        user,
        email_change: { pending: true, email: pendingEmail.email, confirmation_sent: confirmSent, expires_in_hours: EMAIL_CHANGE_TTL_HOURS },
      });
    }

    return NextResponse.json({ user });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});

/** The session token of this request (bearer or cookie, as requireAuth reads it). */
function requestSessionToken(request: NextRequest): string | null {
  const auth = request.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return request.cookies.get('nucrm_session')?.value ?? null;
}

/**
 * null when the caller re-proved the account, else the refusal. A password
 * account must send its current password. An SSO-only account (no password)
 * must be on a session an SSO sign-in created in the last
 * SSO_REAUTH_WINDOW_MINUTES (lib/auth/email-change.ts).
 */
async function reauthenticateForEmailChange(
  request: NextRequest,
  ctx: { userId: string; tenantId: string },
  passwordHash: string | null,
  currentPassword: string | undefined,
): Promise<NextResponse | null> {
  if (passwordHash) {
    if (!currentPassword) {
      return NextResponse.json(apiFail('CURRENT_PASSWORD_REQUIRED', 'Enter your current password to change your email'), { status: 400 });
    }
    if (!await verifyPassword(currentPassword, passwordHash)) {
      return NextResponse.json(apiFail('WRONG_PASSWORD', 'Current password is incorrect'), { status: 401 });
    }
    return null;
  }

  const token = requestSessionToken(request);
  const tokenHash = token ? await hashToken(token) : null;
  // sessions is user-scoped, sso_sessions tenant-scoped: the block names both.
  const facts = tokenHash
    ? await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
      const [session] = await tx.select({ createdAt: sessions.createdAt }).from(sessions)
        .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.userId, ctx.userId))).limit(1);
      const [sso] = await tx.select({ id: ssoSessions.id }).from(ssoSessions)
        .where(and(eq(ssoSessions.sessionId, tokenHash), eq(ssoSessions.userId, ctx.userId))).limit(1);
      return { sessionCreatedAt: session?.createdAt ?? null, fromSso: Boolean(sso) };
    })
    : { sessionCreatedAt: null, fromSso: false };
  if (isRecentSsoSession(facts)) return null;
  return NextResponse.json(apiFail(
    'REAUTH_REQUIRED',
    `Sign in again with single sign-on, then change your email within ${SSO_REAUTH_WINDOW_MINUTES} minutes`,
  ), { status: 403 });
}
