/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The sign-in second factor, shared by POST_login (lib/auth/api-handlers.ts)
 * and the deprecated POST /api/v1/auth/login so the two cannot drift again.
 *
 * Replay: a TOTP code is accepted for ±1 step (~90 s), and nothing remembered
 * which step was last used, so an observed code could sign in again inside that
 * window. `users.totp_verified_at` (written at enrollment, never read before)
 * now holds the start of the last accepted step. Accepting a code is a
 * conditional UPDATE that only wins when the matched step is later than the
 * stored one, so a replay, and a concurrent second use of the same code, are
 * refused. Enrollment stores `now()`, which also retires the enrollment code.
 *
 * Both claims fail closed: a write error or a lost race denies the login.
 * The caller records every `ok: false` as a failed attempt (brute-force lockout).
 */
import { createHash } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { users } from '@/drizzle/schema';
import { withUserContext } from '@/lib/db/rls';
import { devLogger } from '@/lib/dev-logger';
import { matchTOTPStep, TOTP_STEP_SECONDS } from '@/lib/auth/totp';

export interface SecondFactorUser {
  id: string;
  totpSecret: string | null;
  totpBackupCodes: unknown;
}

export type SecondFactorResult =
  | { ok: true; method: 'totp' | 'backup_code' }
  | { ok: false; reason: 'invalid' | 'replayed' };

/** Record `step` as the last accepted TOTP step unless it is at or before the stored one. */
export async function claimTotpStep(userId: string, step: number): Promise<boolean> {
  try {
    const claimed = await withUserContext(userId, async (tx) =>
      await tx.update(users)
        .set({ totpVerifiedAt: new Date(step * TOTP_STEP_SECONDS * 1000) })
        .where(and(
          eq(users.id, userId),
          sql`(${users.totpVerifiedAt} IS NULL OR floor(extract(epoch from ${users.totpVerifiedAt}) / ${TOTP_STEP_SECONDS}) < ${step})`,
        ))
        .returning({ id: users.id })
    );
    return claimed.length > 0;
  } catch (e) {
    devLogger.error(e as Error, '[Auth] Failed to record the TOTP step — denying login');
    return false;
  }
}

/**
 * #3075: a backup code counts as used only once the conditional consume write
 * wins; a lost claim or failed write denies, never reuses.
 */
async function consumeBackupCode(user: SecondFactorUser, token: string): Promise<boolean> {
  if (!user.totpBackupCodes) return false;
  const hash = createHash('sha256').update(token.toUpperCase()).digest('hex');
  const codes: string[] = typeof user.totpBackupCodes === 'string'
    ? JSON.parse(user.totpBackupCodes)
    : (user.totpBackupCodes as string[]);
  if (!codes.includes(hash)) return false;
  try {
    const consumed = await withUserContext(user.id, async (tx) =>
      await tx.update(users)
        .set({ totpBackupCodes: codes.filter((x: string) => x !== hash) })
        .where(and(
          eq(users.id, user.id),
          sql`${users.totpBackupCodes} @> jsonb_build_array(${hash})`,
        ))
        .returning({ id: users.id })
    );
    if (consumed.length > 0) return true;
    devLogger.warn('[Auth] Backup code already consumed by a concurrent login — denying');
  } catch (e) {
    devLogger.error(e as Error, '[Auth] Failed to consume backup code — denying login');
  }
  return false;
}

/** Check a submitted TOTP or backup code for a user with TOTP enabled. */
export async function verifyLoginSecondFactor(user: SecondFactorUser, rawToken: unknown): Promise<SecondFactorResult> {
  const token = String(rawToken ?? '').trim();
  if (!token) return { ok: false, reason: 'invalid' };

  const step = matchTOTPStep(user.totpSecret ?? '', token);
  if (step !== null) {
    return (await claimTotpStep(user.id, step))
      ? { ok: true, method: 'totp' }
      : { ok: false, reason: 'replayed' };
  }
  return (await consumeBackupCode(user, token))
    ? { ok: true, method: 'backup_code' }
    : { ok: false, reason: 'invalid' };
}
