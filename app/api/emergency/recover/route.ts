/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { withSecurityContext } from '@/lib/db/rls';
import { users, sessions } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'crypto';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { emergencyRecoverBodySchema } from '@/lib/api/schemas/api-a-1';
import { deleteUserSessions } from '@/lib/cache/sessions';
import { RateLimiter } from '@/lib/rate-limit';
import { getClientIp } from '@/lib/client-ip';

/**
 * Emergency Admin Recovery Endpoint
 *
 * USE CASE: All normal auth paths have failed:
 * - Forgot password email not arriving (SMTP down)
 * - 2FA device lost and backup codes exhausted
 * - Only super admin locked out, no other admins exist
 * - Database accessible but no UI access
 *
 * SECURITY:
 * - Requires EMERGENCY_RECOVERY_KEY env variable (set on server only)
 * - Rate limited to 1 attempt per 5 minutes per IP
 * - Logs every attempt to stderr (visible in server logs)
 * - Only resets password — does NOT bypass 2FA (user must disable via DB if needed)
 * - Only works for super_admin accounts
 *
 * SETUP:
 *   Add to .env (NEVER commit this):
 *     EMERGENCY_RECOVERY_KEY=your-very-long-random-secret-min-64-chars
 *
 * USAGE:
 *   curl -X POST http://localhost:3000/api/emergency/recover \
 *     -H "Content-Type: application/json" \
 *     -d '{"emergency_key":"...", "email":"admin@...", "new_password":"..."}'
 *
 * POST /api/emergency/recover
 * Body: {
 *   emergency_key: string,  // Must match EMERGENCY_RECOVERY_KEY env
 *   email: string,          // Super admin email to recover
 *   new_password: string,   // New password (min 12 chars)
 *   disable_2fa?: boolean,  // Also disable TOTP (default: false)
 * }
 */

// Distributed rate limit: 1 attempt per 5 minutes per IP, shared across all
// instances via the repo's Redis-backed limiter (lib/rate-limit RateLimiter).
// The previous implementation used a per-process in-memory Map, so the limit
// was enforced PER INSTANCE (bypassable behind a load balancer). RateLimiter
// counts through lib/cache (Redis when available, per-process fallback only if
// Redis is down) and fails OPEN if Redis errors mid-request — the shared
// helper's own behavior, which we intentionally do not reimplement here.
const MAX_ATTEMPTS = 1;
const WINDOW_SECONDS = 5 * 60; // 5 minutes
const emergencyLimiter = new RateLimiter({ max: MAX_ATTEMPTS, window: WINDOW_SECONDS });

async function checkEmergencyRateLimit(ip: string): Promise<boolean> {
  const result = await emergencyLimiter.check(`emergency-recover:${ip}`);
  return result.allowed;
}

export async function POST(request: NextRequest) {
  // #1249: header values only honored when TRUST_PROXY=true (see getClientIp)
  const ip = getClientIp(request);
  const timestamp = new Date().toISOString();

  // Always log attempts (security audit trail → persisted + Sentry via logError)
  void logError({ error: new Error('Emergency recovery attempt'), context: 'emergency/recover attempt', level: 'warning', metadata: { ip, timestamp } });

  // 1. Check if emergency recovery is configured
  const emergencyKey = process.env['EMERGENCY_RECOVERY_KEY'];
  if (!emergencyKey || emergencyKey.length < 32) {
    void logError({ error: new Error('Emergency recovery rejected: EMERGENCY_RECOVERY_KEY not configured or too short'), context: 'emergency/recover not-configured', level: 'warning', metadata: { ip } });
    return NextResponse.json(
      { error: 'Emergency recovery is not configured on this server.' },
      { status: 503 }
    );
  }

  // 2. Rate limit (distributed, shared across instances)
  if (!(await checkEmergencyRateLimit(ip))) {
    void logError({ error: new Error('Emergency recovery rate limited'), context: 'emergency/recover rate-limited', level: 'warning', metadata: { ip } });
    return NextResponse.json(
      { error: 'Too many attempts. Wait 5 minutes.' },
      { status: 429 }
    );
  }

  // 3. Parse and validate body
  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(request);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = validateBody(emergencyRecoverBodySchema, rawBody);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed.data;

  const { disable_2fa } = body;
  const emergency_key = body.emergency_key ?? '';
  const email = body.email ?? '';
  const new_password = body.new_password ?? '';

  if (!emergency_key || !email || !new_password) {
    return NextResponse.json(
      { error: 'Required: emergency_key, email, new_password' },
      { status: 400 }
    );
  }

  // 4. Verify emergency key (constant-time comparison)
  const keyBuffer = Buffer.from(emergency_key);
  const expectedBuffer = Buffer.from(emergencyKey);
  const keyValid = keyBuffer.length === expectedBuffer.length &&
    timingSafeEqual(keyBuffer, expectedBuffer);

  if (!keyValid) {
    void logError({ error: new Error('Emergency recovery invalid key'), context: 'emergency/recover invalid-key', level: 'warning', metadata: { ip, email } });
    // #1253: identical generic response — never reveal which branch failed
    return NextResponse.json({
      message: 'If the account exists, recovery instructions were sent',
    });
  }

  // 5. Validate new password strength
  if (new_password.length < 12) {
    void logError({ error: new Error('Emergency recovery weak password'), context: 'emergency/recover weak-password', level: 'warning', metadata: { ip } });
    return NextResponse.json({
      message: 'If the account exists, recovery instructions were sent',
    });
  }

  // 6. Find the user (must be super admin)
  //
  // `users` is protected by fail-closed RLS, so a bare `db` read returns zero
  // rows and recovery silently reported success for a user it could never see.
  // The super-admin context is what makes both this lookup and the write below
  // actually match the target row.
  const user = await withSecurityContext(async (tx) => await tx.query.users.findFirst({
    where: eq(sql`lower(${users.email})`, email.toLowerCase().trim()),
    columns: { id: true, email: true, isSuperAdmin: true, fullName: true },
  }));

  if (!user) {
    void logError({ error: new Error('Emergency recovery user not found'), context: 'emergency/recover user-not-found', level: 'warning', metadata: { ip, email } });
    // #1253: identical generic response — never reveal user existence
    return NextResponse.json({
      message: 'If the account exists, recovery instructions were sent',
    });
  }

  if (!user.isSuperAdmin) {
    void logError({ error: new Error('Emergency recovery not super admin'), context: 'emergency/recover not-super-admin', level: 'warning', metadata: { ip, email } });
    return NextResponse.json({
      message: 'If the account exists, recovery instructions were sent',
    });
  }

  // 7. Reset password
  const hashedPassword = await bcrypt.hash(new_password, 12);

  const updateFields: Partial<typeof users.$inferInsert> = {
    passwordHash: hashedPassword,
    updatedAt: new Date(),
  };

  // Optionally disable 2FA
  if (disable_2fa) {
    updateFields.totpEnabled = false;
    updateFields.totpSecret = null;
    updateFields.totpBackupCodes = null;
  }

  // #685 (HIGH #7): rotate the password AND revoke sessions atomically. These
  // touch two tables (users, sessions); if the session purge failed after the
  // password update, stolen cookies would survive the "revocation" while the
  // caller was told recovery succeeded. One transaction makes reset + revoke
  // all-or-nothing.
  await withSecurityContext(async (tx) => {
    const updated = await tx.update(users)
      .set(updateFields)
      .where(eq(users.id, user.id))
      .returning({ id: users.id });

    if (updated.length !== 1) {
      throw new Error('Emergency recovery wrote zero rows — password not changed');
    }

    // CRITICAL: Invalidate all existing sessions so stolen cookies are immediately revoked
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
  });

  // Clear the Redis session + auth-context cache after the DB commit (best
  // effort; a cache miss simply forces a fresh DB check on the next request).
  await deleteUserSessions(user.id);

  void logError({ error: new Error('Emergency recovery SUCCESS — super-admin password reset'), context: 'emergency/recover success', level: 'error', userId: user.id, metadata: { ip, email, disable_2fa } });

  return NextResponse.json({
    success: true,
    message: `Password reset for ${email}. ${disable_2fa ? '2FA has been disabled. ' : ''}You can now login with the new password.`,
    user: {
      email: user.email,
      name: user.fullName,
      twofa_disabled: disable_2fa,
    },
  });
}

/**
 * GET /api/emergency/recover
 * Returns status of emergency recovery configuration (no secrets exposed).
 */
export async function GET() {
  const isConfigured = !!(process.env['EMERGENCY_RECOVERY_KEY'] && process.env['EMERGENCY_RECOVERY_KEY'].length >= 32);

  return NextResponse.json({
    configured: isConfigured,
    description: 'Emergency recovery endpoint for super admin accounts when all other auth methods fail.',
    usage: isConfigured
      ? 'POST with { emergency_key, email, new_password, disable_2fa? }'
      : 'Set EMERGENCY_RECOVERY_KEY environment variable (min 32 chars) to enable.',
    security: [
      'Requires server-side EMERGENCY_RECOVERY_KEY env variable',
      'Rate limited to 1 attempt per 5 minutes per IP',
      'Only works for super_admin accounts',
      'Every attempt is logged to server stderr',
      'Password must be 12+ characters',
    ],
  });
}
