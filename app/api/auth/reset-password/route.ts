/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { setTokenIssueContext, setUserContext } from '@/lib/db/rls';
import { db } from '@/drizzle/db';
import { users, passwordResets, sessions } from '@/drizzle/schema';
import { eq, and, gt, isNull } from 'drizzle-orm';
import { createHash } from 'crypto';
import { hashPassword, createToken, hashToken, setSessionCookie } from '@/lib/auth/session';
import { loginRequiresTwoFactorEnrollment } from '@/lib/auth/two-factor-policy';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_ENROLLMENT_SESSION_DAYS, TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';
import { newPasswordSchema } from '@/lib/api/schemas/auth';
import { sendTelegramToUser } from '@/lib/email/service';
import { logError } from '@/lib/errors-server';
import { checkRateLimit } from '@/lib/rate-limit';

const schema = z.object({
  token: z.string().min(1),
  password: newPasswordSchema,
});

export async function POST(request: NextRequest) {
  try {
    const rateLimited = await checkRateLimit(request, { action: 'reset-password', max: 5, windowMinutes: 15 });
    if (rateLimited) return rateLimited;

    const body = await readJsonBody(request);
    const validated = validateBody(schema, body);
    if (validated instanceof NextResponse) return validated;
    const { token, password } = validated.data;

    const tokenHash = createHash('sha256').update(token).digest('hex');

    const newPasswordHash = await hashPassword(password);

    // Atomically CLAIM the reset token before doing anything else. Previously
    // this route did a plain SELECT and only marked the token deleted later in
    // the transaction, so two concurrent requests with the same valid token
    // could both pass the SELECT and each reset the password / mint a session
    // (TOCTOU double-use). The conditional UPDATE ... WHERE deleted_at IS NULL
    // RETURNING lets exactly one request win: the row is claimed in a single
    // atomic statement, and a second request gets zero rows back.
    //
    // Pre-auth by construction: the holder of a reset token has proven nothing
    // that RLS recognises, so the claim runs under app.token_issue (the narrow
    // privilege that admits UPDATE/INSERT on password_resets without an
    // authenticated user) and names the credential it is claiming, which is what
    // keeps the 0135 arms to exactly this row. Once the row is claimed we know
    // userId and switch to app.current_user for the users/sessions writes.
    const claimed = await db.transaction(async (tx) => {
      await setTokenIssueContext(tx, { credential: tokenHash });
      const [reset] = await tx
        .update(passwordResets)
        .set({ deletedAt: new Date() })
        .where(and(
          eq(passwordResets.token, tokenHash),
          isNull(passwordResets.deletedAt),
          gt(passwordResets.expiresAt, new Date())
        ))
        .returning({ id: passwordResets.id, userId: passwordResets.userId });

      if (!reset) return null;

      await setUserContext(reset.userId, tx);

      // #3401: a reset token can outlive the account it was issued to — soft
      // delete keeps both rows. The claim above still commits: the token burns,
      // the password does not change, and the caller gets the same 400 an expired
      // link gets. Without this read, deletedAt was a flag on users and not a
      // revocation.
      const [live] = await tx
        .select({ id: users.id, totpEnabled: users.totpEnabled, isSuperAdmin: users.isSuperAdmin })
        .from(users)
        .where(and(eq(users.id, reset.userId), isNull(users.deletedAt)))
        .limit(1);

      if (!live) return null;

      // Update password
      await tx.update(users)
        .set({ passwordHash: newPasswordHash, updatedAt: new Date() })
        .where(eq(users.id, reset.userId));

      // Invalidate all existing sessions
      await tx.delete(sessions)
        .where(eq(sessions.userId, reset.userId));

      // #5302: a reset link proves control of the mailbox, not the second
      // factor. A TOTP user gets no session here and signs in again with
      // password + code; minting one would let a stolen inbox bypass 2FA.
      if (live.totpEnabled) return { userId: reset.userId, sessionToken: null, sessionDays: 0, enroll: false };

      // Same tenant "2FA required" gate as POST_login: without it a user sent to
      // forced enrollment could reset their password into a full session.
      const enroll = await loginRequiresTwoFactorEnrollment({ id: reset.userId, totpEnabled: live.totpEnabled, isSuperAdmin: live.isSuperAdmin }, tx);
      const sessionDays = enroll ? TWO_FACTOR_ENROLLMENT_SESSION_DAYS : 30;
      const sessionToken = await createToken(reset.userId, sessionDays, enroll ? TWO_FACTOR_ENROLLMENT_SCOPE : undefined);
      const sessionTokenHash = await hashToken(sessionToken);
      await tx.insert(sessions).values({
        userId: reset.userId,
        tokenHash: sessionTokenHash,
        expiresAt: new Date(Date.now() + sessionDays * 24 * 60 * 60 * 1000),
      });

      return { userId: reset.userId, sessionToken, sessionDays, enroll };
    });

    if (!claimed) return NextResponse.json({ error: 'Invalid or expired reset link' }, { status: 400 });

    if (claimed.sessionToken) await setSessionCookie(claimed.sessionToken, claimed.sessionDays);

    // Send Telegram password change alert
    sendTelegramToUser({
      userId: claimed.userId,
      title: '🔑 Password Changed',
      message: 'Your account password has been successfully changed. If this wasn\'t you, contact support immediately.',
      icon: '⚠️',
    }).catch((err) => logError({ error: err, context: 'auth/reset-password async side-effect' }));

    if (!claimed.sessionToken) return NextResponse.json({ ok: true, requires_login: true });
    return NextResponse.json(claimed.enroll ? { ok: true, requires_2fa_enrollment: true, redirect: TWO_FACTOR_SETUP_PATH } : { ok: true });
  } catch (err) {
    return apiError(err);
  }
}
