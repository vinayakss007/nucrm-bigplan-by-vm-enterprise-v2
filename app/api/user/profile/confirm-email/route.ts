/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/user/profile/confirm-email  { token }
 *
 * Applies the email change PATCH /api/user/profile recorded as pending, once
 * the signed-in user brings the token mailed to the new address
 * (lib/auth/email-change.ts). The switch is one conditional UPDATE keyed on
 * the stored token hash, so a link redeems once. Every other session of the
 * user is then revoked; this one stays signed in.
 */
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { users, sessions } from '@/drizzle/schema';
import { requireAuth, requireCsrf } from '@/lib/auth/middleware';
import { withUserContext } from '@/lib/db/rls';
import { hashToken } from '@/lib/auth/session';
import { checkRateLimit } from '@/lib/rate-limit';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { hashEmailChangeToken, pendingEmailChangeAccepts, PENDING_EMAIL_CHANGE_KEY, readPendingEmailChange } from '@/lib/auth/email-change';

const confirmEmailChangeSchema = z.object({ token: z.string().trim().min(1).max(256) });

const INVALID = () => NextResponse.json(apiFail('INVALID_OR_EXPIRED', 'This email change link is invalid or has expired'), { status: 400 });

/** drizzle wraps the pg error, so walk the cause chain for 23505 (users.email is unique). */
function isUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function requestSessionToken(request: NextRequest): string | null {
  const auth = request.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return request.cookies.get('nucrm_session')?.value ?? null;
}

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const csrf = requireCsrf(request);
    if (csrf) return csrf;
    const limited = await checkRateLimit(request, { action: 'confirm-email-change', max: 10, windowMinutes: 60 });
    if (limited) return limited;

    const validated = validateBody(confirmEmailChangeSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const { token } = validated.data;
    const tokenHash = hashEmailChangeToken(token);
    const current = requestSessionToken(request);
    const currentHash = current ? await hashToken(current) : null;

    const result = await withUserContext(ctx.userId, async (tx) => {
      const [row] = await tx.select({ email: users.email, metadata: users.metadata })
        .from(users).where(eq(users.id, ctx.userId)).limit(1);
      const pending = readPendingEmailChange(row?.metadata);
      if (!row || !pending || !pendingEmailChangeAccepts(pending, token)) return null;

      // The claim: only the row still holding this token's hash switches.
      const [switched] = await tx.update(users)
        .set({
          email: pending.email,
          // The link reached the new address, which proves it.
          emailVerified: true,
          metadata: sql`COALESCE(${users.metadata}, '{}'::jsonb) - ${PENDING_EMAIL_CHANGE_KEY}::text`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(users.id, ctx.userId),
          sql`${users.metadata} -> ${PENDING_EMAIL_CHANGE_KEY}::text ->> 'token_hash' = ${tokenHash}`,
        ))
        .returning({ email: users.email });
      if (!switched) return null;

      // Sign out everywhere else: a session opened with the old address
      // (possibly by someone else) must not survive the change.
      await tx.delete(sessions).where(currentHash
        ? and(eq(sessions.userId, ctx.userId), ne(sessions.tokenHash, currentHash))
        : eq(sessions.userId, ctx.userId));
      return { oldEmail: row.email, email: switched.email };
    });
    if (!result) return INVALID();

    await logAudit({
      tenantId: ctx.tenantId, userId: ctx.userId,
      action: 'user.email_changed', entityType: 'user', entityId: ctx.userId,
      oldData: { email: result.oldEmail }, newData: { email: result.email },
    });
    return NextResponse.json({ ok: true, email: result.email });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(apiFail('EMAIL_IN_USE', 'That email is already in use'), { status: 409 });
    }
    return apiError(err);
  }
});
