/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { logAudit } from '@/lib/audit';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth, can } from '@/lib/auth/middleware';
import { checkLimit, limitsEnforce, planLimitReachedResponse } from '@/lib/usage/middleware';
import { admitSeat } from '@/lib/usage/seats';
import { db } from '@/drizzle/db';
import { tenants, invitations, users, tenantMembers, roles } from '@/drizzle/schema';
import { eq, and, sql, or, isNull } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { randomBytes } from 'crypto';
import { z } from 'zod';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { escapeHtml } from '@/lib/email/escape-html';
import { inviteRoleCeilingDenial } from '@/lib/auth/invite-role-ceiling';

const inviteSendSchema = z.object({
  email: z.string().email('Valid email is required'),
  roleSlug: z.string().trim().max(50).optional().default('sales_rep'),
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const limited = await rateLimitMutating(request, 'invites', 'post');
    if (limited) return limited;

    if (!can(ctx, 'team.invite') && !ctx.isAdmin) {
      return NextResponse.json({ error: 'Permission denied: team.invite required' }, { status: 403 });
    }

    const raw = await readJsonBody(request);
    const parsed = validateBody(inviteSendSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { email, roleSlug } = parsed.data;
    const emailLower = email.toLowerCase();

    // 1. Check if already a member
    // (Removed a dead relational query here: it referenced an undefined `user` relation and
    // threw "reading 'referencedTable'", so every invite returned 500. Its result was unused.)
    const memberCheck = await db
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(
        eq(tenantMembers.tenantId, ctx.tenantId),
        eq(sql`lower(${users.email})`, emailLower),
        eq(tenantMembers.status, 'active')
      ))
      .limit(1);

    if (memberCheck.length > 0) {
      return NextResponse.json({ error: 'This person is already a team member' }, { status: 409 });
    }

    // 2. Check plan user limits (records a violation + alerts owner; only blocks when USAGE_LIMITS=on)
    const overLimit = await checkLimit(ctx, 'users');
    if (overLimit) return overLimit;

    // Reject unknown/soft-deleted roles (mirrors member create/change_role).
    const [role] = await db.select({ id: roles.id, permissions: roles.permissions })
      .from(roles)
      .where(and(or(isNull(roles.tenantId), eq(roles.tenantId, ctx.tenantId)), eq(roles.slug, roleSlug), isNull(roles.deletedAt)))
      .limit(1);
    if (!role) return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid role'), { status: 400 });

    // finder3 #5: no inviting above your own role. Re-sending rewrites the pending
    // invitation's role (the upsert below), so resend and role edits pass here too.
    const ceiling = inviteRoleCeilingDenial(ctx, { slug: roleSlug, permissions: role.permissions });
    if (ceiling) return NextResponse.json(apiFail('FORBIDDEN', ceiling), { status: 403 });

    // Tenant row used for branding/links in the invitation email
    const tenantRow = await db.query.tenants.findFirst({
      where: eq(tenants.id, ctx.tenantId),
      columns: { name: true, primaryColor: true },
    });

    // 3. Upsert invitation
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    // finder3 #9: the pre-flight above counts active members only and takes no
    // lock. A pending invitation reserves a seat, so it is counted here, under the
    // tenant row lock, in the same transaction as the write.
    const enforceSeats = limitsEnforce(ctx);
    const written = await db.transaction(async (tx) => {
      if (enforceSeats) {
        const seat = await admitSeat(tx, ctx.tenantId, { countPendingInvites: true, excludeInviteEmail: emailLower });
        if (!seat.admitted) return seat;
      }
      const [inv] = await tx.insert(invitations).values({
        tenantId: ctx.tenantId,
        email: emailLower,
        roleSlug: roleSlug,
        token,
        expiresAt,
        invitedBy: ctx.userId
      })
      .onConflictDoUpdate({
        target: [invitations.tenantId, invitations.email],
        targetWhere: sql`${invitations.deletedAt} IS NULL`,
        set: {
          roleSlug: roleSlug,
          token,
          expiresAt,
          acceptedAt: null,
          updatedAt: new Date()
        }
      })
      .returning();
      return { admitted: true as const, inv };
    });
    if (!written.admitted) return planLimitReachedResponse('users', written.limit, written.actual);
    const inv = written.inv;

    if (!inv) throw new Error('Failed to create invitation');

    // 4. Send email
    const inviter = await db.query.users.findFirst({
      where: eq(users.id, ctx.userId),
      columns: { fullName: true, email: true }
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
    const inviteUrl = `${appUrl}/auth/invite?token=${inv.token}`;
    const accent = tenantRow?.primaryColor ?? '#7c3aed';
    const roleName = roleSlug.replace(/_/g, ' ');

    // Email is best-effort: the invitation row is already committed, so an
    // SMTP failure must NOT 500 (a retry would rotate the token and invalidate
    // the first emailed link). Report delivery status instead.
    // #2126: this flag used to be set only by the `catch`, and `sendEmail` does
    // not throw on a rejected send — it returns `{ success: false }`. So the
    // commonest failure (no provider configured) answered `email_failed: false`
    // while nothing left the building. Take the answer from the result.
    let emailFailed = false;
    try {
      const sent = await sendEmail({
      to: emailLower,
      subject: `${inviter?.fullName ?? 'Someone'} invited you to join ${tenantRow?.name} on NuCRM`,
      html: renderEmailLayout({ bodyHtml: `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto">
          <div style="height:4px;background:linear-gradient(90deg,${escapeHtml(String(accent))},#4f46e5);border-radius:4px 4px 0 0"></div>
          <div style="padding:40px 32px;background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 12px 12px">
            <div style="width:48px;height:48px;background:${escapeHtml(String(accent))};border-radius:12px;display:flex;align-items:center;justify-content:center;margin-bottom:20px">
              <span style="color:#fff;font-size:20px;font-weight:700">${escapeHtml(String(tenantRow?.name?.charAt(0)?.toUpperCase()))}</span>
            </div>
            <h2 style="margin:0 0 8px;color:#111827;font-size:20px">You're invited to ${escapeHtml(String(tenantRow?.name))}</h2>
            <p style="color:#6b7280;margin:0 0 8px;font-size:14px">
              <strong>${escapeHtml(String(inviter?.fullName ?? inviter?.email))}</strong> has invited you to join as
              <strong style="text-transform:capitalize">${escapeHtml(String(roleName))}</strong>.
            </p>
            <p style="color:#6b7280;margin:0 0 28px;font-size:14px">Click the button below to accept and set up your account.</p>
            <a href="${inviteUrl}" style="display:inline-block;background:${escapeHtml(String(accent))};color:#fff;padding:13px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
              Accept Invitation →
            </a>
            <p style="color:#9ca3af;font-size:12px;margin-top:24px">
              Link expires in 7 days.<br>
              <a href="${inviteUrl}" style="color:${escapeHtml(String(accent))};word-break:break-all">${inviteUrl}</a>
            </p>
          </div>
        </div>` }),
      text: `${inviter?.fullName} invited you to ${tenantRow?.name} on NuCRM. Accept: ${inviteUrl}`,
    });
      emailFailed = !sent?.success;
    } catch (emailErr) {
      emailFailed = true;
      await logError({ error: emailErr, context: 'invite email delivery' });
    }

    await logAudit({ 
      tenantId: ctx.tenantId, 
      userId: ctx.userId, 
      action: 'invite_sent', 
      entityType: 'invitation', 
      newData: { email: emailLower, role: roleSlug } 
    });

    return NextResponse.json({ ok: true, email_failed: emailFailed });
 
 
  } catch (err) {
    void logError({ error: err, context: 'tenant/invite/send' });
    return apiError(err);
  }
});
