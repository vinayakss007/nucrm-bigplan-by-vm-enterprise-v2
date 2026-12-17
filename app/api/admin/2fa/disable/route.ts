/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { users } from '@/drizzle/schema';
import { eq, sql } from 'drizzle-orm';
import { logAudit } from '@/lib/audit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';

const schema = z.object({
  user_email: z.string().email(),
  reason: z.string().optional().nullable(),
});

/**
 * Admin Recovery: Disable 2FA for a user
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    // Only super admins can disable 2FA for others
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('SUPER_ADMIN_REQUIRED', 'Super admin required'), { status: 403 });
    }

    const body = await readJsonBody(request);
    const validated = validateBody(schema, body);
    if (validated instanceof NextResponse) return validated;
    const { user_email, reason } = validated.data;

    // Find user
    const userRow = await db.query.users.findFirst({
      where: eq(sql`lower(${users.email})`, user_email.toLowerCase().trim()),
      columns: { id: true, email: true, fullName: true, totpEnabled: true }
    });

    if (!userRow) {
      return NextResponse.json(apiFail('USER_NOT_FOUND', 'User not found'), { status: 404 });
    }

    if (!userRow.totpEnabled) {
      return NextResponse.json(apiFail('USER_DOES_NOT_HAVE_2FA_ENABLED', 'User does not have 2FA enabled'), { status: 400 });
    }

    // Disable 2FA for user
    await db.update(users)
      .set({ 
        totpEnabled: false, 
        totpSecret: null, 
        totpBackupCodes: null,
        updatedAt: new Date()
      })
      .where(eq(users.id, userRow.id));

    // Log the action
    await logAudit({ 
      tenantId: ctx.tenantId, 
      userId: ctx.userId, 
      action: 'admin_disable_2fa', 
      entityType: 'user', 
      entityId: userRow.id, 
      newData: { reason: reason || 'Admin recovery', user_email } 
    });

    return NextResponse.json({
      ok: true,
      message: `2FA disabled for ${userRow.email}`,
      user: { email: userRow.email, full_name: userRow.fullName }
    });
  } catch (err: unknown) {
    return apiError(err instanceof Error ? err : new Error(String(err)));
  }
});
