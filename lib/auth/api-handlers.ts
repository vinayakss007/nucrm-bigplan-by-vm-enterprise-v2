/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { users, sessions, tenants, roles, tenantMembers, emailVerifications, pipelines, dealStages, platformSettings } from '@/drizzle/schema';
import { onboardingProgress } from '@/drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { hashPassword, verifyPassword, createToken, hashToken, makeSessionCookieString, validatePassword } from '@/lib/auth/session';
import { generateCsrfToken, setCsrfCookie } from '@/lib/auth/csrf';
import { cookieSecureForRequest, requestIsHttps } from '@/lib/auth/cookie-security';
import { checkRateLimit } from '@/lib/rate-limit';
import { sendEmail, sendWebhookNotification, sendTelegram } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { sendAdminTelegram } from '@/lib/telegram-admin';
import { devLogger } from '@/lib/dev-logger';
import { logger } from '@/lib/logger';
import { randomBytes, createHash } from 'crypto';
import { verifyTOTP } from '@/lib/auth/totp';
import { loginRequiresTwoFactorEnrollment } from '@/lib/auth/two-factor-policy';
import { TWO_FACTOR_ENROLLMENT_SCOPE, TWO_FACTOR_ENROLLMENT_SESSION_DAYS, TWO_FACTOR_SETUP_PATH } from '@/lib/auth/two-factor-enrollment';
import { installDefaultModules } from '@/lib/modules/auto-install';
import { resolveSignupTemplate, applySignupTemplate } from '@/lib/templates/signup';
import { withSecurityContext, withTenantContext, withUserContext, withAuthLookupContext, setTenantContext } from '@/lib/db/rls';
import { findLoginBlocks, recordFailedAttempt, recordSuccessfulLogin } from '@/lib/security/brute-force';
import { getClientIp } from '@/lib/client-ip';
import { checkLoginIpAllowed } from '@/lib/ip-whitelist';
import { validateBody, readJsonBody, InvalidJsonBodyError } from '@/lib/api/validate';
import { loginSchema, signupSchema } from '@/lib/api/schemas';
import { redactEmail } from '@/lib/logger/pii';

// ── Login ─────────────────────────────────────────────────────
function loginRespond(request: NextRequest, isForm: boolean, data: Record<string, unknown>, status = 200) {
  if (isForm && status >= 400) {
    const dest = new URL('/auth/login', request.url);
    dest.searchParams.set('error', String(data.error || 'Login failed'));
    return NextResponse.redirect(dest);
  }
  return NextResponse.json(data, { status });
}

export async function POST_login(request: NextRequest) {
  const contentType = request.headers.get('content-type') || '';
  const isForm = contentType.includes('application/x-www-form-urlencoded');
  try {
    // #M1: key brute-force lockout on the trusted client IP. getClientIp()
    // only honours x-forwarded-for when TRUST_PROXY=true (behind a trusted
    // proxy); otherwise it returns 'unknown'. Reading the raw header directly
    // let an attacker rotate X-Forwarded-For to evade the per-IP login lockout.
    const ip = getClientIp(request);
    const userAgent = request.headers.get('user-agent') ?? undefined;

    let email: string, password: string, remember_me = false;
    let totpToken: string | undefined;

    if (isForm) {
      const formData = await request.formData();
      // The JSON path lowercases through `loginSchema`; this path took the value
      // raw, so "Admin@x.com" skipped its own lockout and found no user.
      email = ((formData.get('email') as string) || '').trim().toLowerCase();
      password = (formData.get('password') as string) || '';
      remember_me = formData.get('remember_me') === 'on';
      totpToken = (formData.get('totp_token') as string) || undefined;
      if (!email || !password) {
        return NextResponse.redirect(new URL('/auth/login?error=missing_fields', request.url));
      }
    } else {
      const body = await readJsonBody(request);
      const parsed = validateBody(loginSchema, body);
      if (parsed instanceof NextResponse) return parsed;
      email = parsed.data.email;
      password = parsed.data.password;
      remember_me = parsed.data.remember_me;
      totpToken = parsed.data.totp_token;
    }

    // #85: one read answers both block checks. They were two security-context
    // transactions, i.e. eight statements at PP-028's ~200 ms each, on every
    // sign-in attempt. The decision order below is unchanged: IP still wins.
    const blocks = await findLoginBlocks(ip, email);

    // Check if IP is blocked
    const ipBlockCheck = blocks.ip;
    if (ipBlockCheck.blocked) {
      sendAdminTelegram({
        icon: '🛡️',
        title: 'IP Blocked — Brute Force',
        message: `IP: \`${ip}\`\nBlocked until: ${ipBlockCheck.blockedUntil?.toISOString() ?? 'N/A'}\nUser-Agent: ${userAgent ?? 'N/A'}`,
      }).catch((e) => logger.error('[api-handlers] admin alert failed', { error: e instanceof Error ? e.message : String(e) }));
      return loginRespond(request, isForm, { 
        error: 'Too many login attempts. Please try again later.',
        blocked_until: ipBlockCheck.blockedUntil?.toISOString(),
        retry_after: Math.ceil(((ipBlockCheck.blockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000),
      }, 429);
    }

    const limited = await checkRateLimit(request, { action:'login', max:10, windowMinutes:15 });
    if (limited) return limited;

    // Check if email is blocked
    const emailBlockCheck = blocks.email;
    if (emailBlockCheck.blocked) {
      sendAdminTelegram({
        icon: '🛡️',
        title: 'Account Blocked — Brute Force',
        // #1297: redact email before sending to Telegram (may be logged upstream).
        message: `Email: \`${redactEmail(email)}\`\nIP: \`${ip}\`\nBlocked until: ${emailBlockCheck.blockedUntil?.toISOString() ?? 'N/A'}`,
      }).catch((e) => logger.error('[api-handlers] admin alert failed', { error: e instanceof Error ? e.message : String(e) }));
      return loginRespond(request, isForm, { 
        error: 'Too many login attempts for this account. Please try again later.',
        blocked_until: emailBlockCheck.blockedUntil?.toISOString(),
        retry_after: Math.ceil(((emailBlockCheck.blockedUntil?.getTime() ?? Date.now()) - Date.now()) / 1000),
      }, 429);
    }

    // PP-012: no SELECT policy on `users` is satisfiable by an unauthenticated
    // connection, so this lookup matched zero rows and every login answered
    // "Invalid email or password" regardless of what was typed. The auth-lookup
    // context grants the read; #3401's isNull(deletedAt) is what refuses a tombstone.
    const [user] = await withAuthLookupContext(async (tx) =>
      await tx.select().from(users).where(and(eq(users.email, email), isNull(users.deletedAt))).limit(1)
    );

    if (!user || !user.passwordHash || !await verifyPassword(password, user.passwordHash)) {
      await recordFailedAttempt(email, ip, userAgent, 'Invalid credentials');
      logger.warn('Login failed', { email, ip });
      return loginRespond(request, isForm, { error:'Invalid email or password' }, 401);
    }

    // #15: the settings page wrote this list and reported success, but nothing
    // ever read it — a tenant believed it had IP-restricted sign-in while any
    // address could authenticate. Checked here, at sign-in, before a session
    // exists; an existing session is deliberately not cut mid-work.
    if (user.lastTenantId) {
      const gate = await checkLoginIpAllowed(user.lastTenantId, user.id, ip);
      if (!gate.allowed) {
        await recordFailedAttempt(email, ip, userAgent, 'IP not in tenant allow list');
        logger.warn('Login denied by IP allow list', { email, ip, tenantId: user.lastTenantId });
        return loginRespond(request, isForm, {
          error: "Your IP address isn't on this workspace's allow list. Contact your administrator.",
          code: 'ERR_IP_NOT_ALLOWED',
        }, 403);
      }
    }

    // Record successful login
    await recordSuccessfulLogin(email, ip, userAgent);

    // Email verification check (soft — warn but don't block, unless platform requires it)
    const requireVerify = process.env['REQUIRE_EMAIL_VERIFY'] === 'true';
    if (requireVerify && !user.emailVerified && !user.isSuperAdmin) {
      return loginRespond(request, isForm, {
        error: 'Please verify your email address before signing in.',
        needs_verification: true,
        email: user.email,
      }, 403);
    }

    // 2FA check
    if (user.totpEnabled) {
      if (!totpToken) {
        return loginRespond(request, isForm, { requires_2fa: true, email: user.email }, 200);
      }

      let valid = verifyTOTP(user.totpSecret ?? '', String(totpToken));
      if (!valid && user.totpBackupCodes) {
        const hash = createHash('sha256').update(String(totpToken).toUpperCase()).digest('hex');
        const codes: string[] = typeof user.totpBackupCodes === 'string' ? JSON.parse(user.totpBackupCodes) : (user.totpBackupCodes as string[]);
        if (codes.includes(hash)) {
          // #3075: fail closed — the code counts as used only once the conditional
          // consume write wins; a lost claim or failed write denies, never reuses.
          try {
            const consumed = await withUserContext(user.id, async (tx) =>
              await tx.update(users)
                .set({ totpBackupCodes: codes.filter((x:string)=>x!==hash) })
                .where(and(
                  eq(users.id, user.id),
                  sql`${users.totpBackupCodes} @> jsonb_build_array(${hash})`,
                ))
                .returning({ id: users.id })
            );
            if (consumed.length > 0) valid = true;
            else devLogger.warn('[Auth] Backup code already consumed by a concurrent login — denying');
          } catch (e) {
            devLogger.error(e as Error, '[Auth] Failed to consume backup code — denying login');
          }
        }
      }
      if (!valid) return loginRespond(request, isForm, { error:'Invalid 2FA code', requires_2fa:true }, 401);
    }

    // Tenant policy "2FA required" + no TOTP yet: an enrollment-only session (see two-factor-enrollment.ts).
    const enroll = await loginRequiresTwoFactorEnrollment(user);
    const sessionDays = enroll ? TWO_FACTOR_ENROLLMENT_SESSION_DAYS : remember_me ? 30 : 1; // 30 days if remember me, 1 day otherwise
    const token = await createToken(user.id, sessionDays, enroll ? TWO_FACTOR_ENROLLMENT_SCOPE : undefined);
    const tokenHash = await hashToken(token);
    // `sessions_user_own` is FOR ALL with no WITH CHECK, so Postgres reuses its
    // USING clause (user_id = app.current_user) to validate new rows: with no
    // context both the DELETE and the INSERT were denied and login could never
    // issue the session it had just authenticated. Scope it to that identity.
    await withUserContext(user.id, async (tx) => {
      // Invalidate any existing sessions for this user before issuing a new one.
      // This remediates session fixation: an attacker who planted a session
      // token cannot have it survive a legitimate login. Tradeoff: logging in
      // also signs the user out of any other devices/sessions they hold.
      await tx.delete(sessions).where(eq(sessions.userId, user.id));

      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + sessionDays * 24 * 60 * 60 * 1000),
        ipAddress: ip,
        userAgent: userAgent?.slice(0, 255),
      });
    });

    const sessionCookieStr = makeSessionCookieString(token, sessionDays, requestIsHttps(request));
    const csrfToken = generateCsrfToken();
    if (isForm) {
      const dest = new URL(enroll ? TWO_FACTOR_SETUP_PATH : '/tenant/dashboard', request.url);
      const redirectRes = NextResponse.redirect(dest);
      redirectRes.headers.set('Set-Cookie', sessionCookieStr);
      redirectRes.headers.append('Set-Cookie', setCsrfCookie(csrfToken, cookieSecureForRequest(request)));
      return redirectRes;
    }
    const response = NextResponse.json({ 
      ok:true, ...(enroll ? { requires_2fa_enrollment: true, redirect: TWO_FACTOR_SETUP_PATH } : {}),
      user:{ id:user.id, email:user.email, full_name:user.fullName, is_super_admin:user.isSuperAdmin } 
    });
    response.headers.append('Set-Cookie', sessionCookieStr);
    response.headers.append('Set-Cookie', setCsrfCookie(csrfToken, cookieSecureForRequest(request)));
    return response;
  } catch (err) {
    if (err instanceof InvalidJsonBodyError) {
      return loginRespond(request, isForm, { error: 'Invalid JSON body' }, 400);
    }
    devLogger.error(err as Error, '[auth/login]');
    return loginRespond(request, isForm, { error:'Login failed. Please try again.' }, 500);
  }
}

// ── Signup ────────────────────────────────────────────────────
export async function POST_signup(request: NextRequest) {
  try {
    // Rate limiting to prevent abuse
    const limited = await checkRateLimit(request, { action:'signup', max:5, windowMinutes:60 });
    if (limited) return limited;

    // Check if signups are allowed at platform level
    let allowSignups = true;
    try {
      // 0088 makes the platform-wide (tenant_id IS NULL) row visible only to a
      // security context. This read has to run in one: the `catch` below
      // defaults to OPEN, so silently reading nothing after an operator set
      // allow_signups=false would re-enable registration behind their back.
      const [allowSignupsSetting] = await withSecurityContext(async (tx) =>
        await tx
          .select({ value: platformSettings.value })
          .from(platformSettings)
          .where(and(eq(platformSettings.key, 'allow_signups'), isNull(platformSettings.tenantId)))
          .limit(1)
      );
      allowSignups = allowSignupsSetting?.value !== 'false';
    } catch {
      // Silently skip during migration/setup when tables may not exist yet
      allowSignups = true;
    }
    
    if (!allowSignups) {
      return NextResponse.json({ error: 'Signups are currently disabled. Please contact support.' }, { status: 403 });
    }

    const body = await readJsonBody(request);
    const parsed = validateBody(signupSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const { email, password, full_name: fullName } = parsed.data;
    const workspaceName = parsed.data.workspace_name?.trim() || `${fullName.trim().split(/\s+/)[0]}'s Workspace`;
    const template = await resolveSignupTemplate(parsed.data.template);

    const passwordError = validatePassword(password);
    if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });

    // Same RLS lookup gap as login, and deliberately NOT filtered on deletedAt (#3401): a
    // tombstone holds the UNIQUE email, so the 409 must see it or the re-signup dies on 23505.
    const [existing] = await withAuthLookupContext(async (tx) =>
      await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
    );
    if (existing) {
      return NextResponse.json({ error: 'An account with this email already exists' }, { status: 409 });
    }

    const trialDays = parseInt(process.env.DEFAULT_TRIAL_DAYS ?? '14');
    
    // PP-011: the first two rows of any new workspace are created before a user
    // or tenant exists, so `users_insert_auth` / `tenants_authenticated_insert`
    // could never be satisfied. They run under the narrow bootstrap INSERT
    // policies added by 0088 instead.
    const { user, tenant } = await withSecurityContext(async (tx) => {
      const [u] = await tx.insert(users).values({
        email,
        passwordHash: await hashPassword(password),
        fullName,
      }).returning();

      if (!u) throw new Error('Failed to create user');

      const base = workspaceName.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'').slice(0,40) || 'workspace';
      const slug = `${base}-${Date.now().toString(36)}`;
      
      const [t] = await tx.insert(tenants).values({
        name: workspaceName,
        slug,
        ownerId: u.id,
        planId: 'free',
        status: 'trialing',
        trialEndsAt: new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000),
      }).returning();

      if (!t) throw new Error('Failed to create tenant');

      // Everything below is tenant-scoped (roles, tenant_members, pipelines,
      // deal_stages, onboarding_progress, tenant_modules). Those policies key
      // off app.current_tenant, which cannot exist before this row does — so
      // the context is set here, on this connection, for the rest of the tx.
      await setTenantContext(t.id, u.id, tx);

      // CRITICAL: Create tenant_member row — user is ADMIN of their own org
      let adminRole;
      [adminRole] = await tx.select().from(roles).where(and(eq(roles.tenantId, t.id), eq(roles.slug, 'admin'), isNull(roles.deletedAt))).limit(1);
      
      if (!adminRole) {
        [adminRole] = await tx.insert(roles).values({
          tenantId: t.id,
          slug: 'admin',
          name: 'Administrator',
          permissions: { all: true },
          isSystem: true,
        }).returning();
      }

      if (!adminRole) throw new Error('Failed to create admin role');

      await tx.insert(tenantMembers).values({
        tenantId: t.id,
        userId: u.id,
        roleId: adminRole.id,
        roleSlug: 'admin',
        status: 'active',
        joinedAt: new Date(),
      }).onConflictDoUpdate({
        target: [tenantMembers.tenantId, tenantMembers.userId],
        targetWhere: sql`${tenantMembers.deletedAt} IS NULL`,
        set: { status: 'active', roleId: adminRole.id, roleSlug: 'admin', updatedAt: new Date() }
      });

      // Set last_tenant_id so they land in their org after login
      await tx.update(users).set({ lastTenantId: t.id }).where(eq(users.id, u.id));

      // 1. Create Default Sales Pipeline
      const [pipeline] = await tx.insert(pipelines).values({
        tenantId: t.id,
        name: 'Sales Pipeline',
        isDefault: true,
      }).returning();

      if (!pipeline) throw new Error('Failed to create pipeline');

      // 2. Create Default Stages (0-based ordering)
      const defaultStages = [
        { name: 'Lead', order: 0 },
        { name: 'Qualified', order: 1 },
        { name: 'Proposal', order: 2 },
        { name: 'Negotiation', order: 3 },
        { name: 'Won', order: 4 },
        { name: 'Lost', order: 5 },
      ];

      await tx.insert(dealStages).values(
        defaultStages.map((s) => ({
          tenantId: t.id,
          pipelineId: pipeline.id,
          name: s.name,
          order: s.order,
        }))
      );

      // 3. Create Default Roles (beyond admin) - with conflict handling
      const [existingSalesRep] = await tx.select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, t.id), eq(roles.slug, 'sales_rep'), isNull(roles.deletedAt)))
        .limit(1);

      if (!existingSalesRep) {
        await tx.insert(roles).values({
          tenantId: t.id,
          slug: 'sales_rep',
          name: 'Sales Representative',
          isSystem: false,
          sortOrder: 2,
          permissions: {
            'contacts.view': true, 'contacts.create': true, 'contacts.edit': true,
            'deals.view': true, 'deals.create': true, 'deals.edit': true,
            'tasks.view': true, 'tasks.create': true, 'tasks.manage': true,
          },
        });
      }

      // 4. Install plan-based default modules (covers core-crm, automation-basic, etc.)
      // Must share this transaction: on a separate pooled connection it would
      // carry no tenant context, and tenant_modules is RLS-protected.
      await installDefaultModules(t.id, 'free', template?.slug ?? undefined, tx);
      const appliedTemplate = await applySignupTemplate(tx, t.id, u.id, template); // optional industry template (#5257)
      // No onboarding UI: users land on the dashboard, so onboarding_complete is written now.
      await tx.insert(onboardingProgress).values([
        { tenantId: t.id, userId: u.id, stepName: 'account_created', isCompleted: true, completedAt: new Date() },
        { tenantId: t.id, userId: u.id, stepName: 'onboarding_complete', isCompleted: true, completedAt: new Date() },
        ...(appliedTemplate ? [{ tenantId: t.id, userId: u.id, stepName: `product_selected:${appliedTemplate}`, isCompleted: true, completedAt: new Date() }] : []),
      ]).onConflictDoNothing();

      return { user: u, tenant: t };
    });

    // Session + email verification (atomic)
    // #M1: use the trusted client IP (TRUST_PROXY-gated) for the session audit
    // record rather than the spoofable raw X-Forwarded-For header.
    const ip = getClientIp(request);
    const userAgent = request.headers.get('user-agent') ?? undefined;
    const token = await createToken(user.id);
    const tokenHash = await hashToken(token);

    await withTenantContext(tenant.id, user.id, async (tx) => {
      await tx.insert(sessions).values({
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        ipAddress: ip,
        userAgent: userAgent?.slice(0, 255),
      });

      // Queue email verification token inside the same transaction
      if (process.env.RESEND_API_KEY || process.env.SMTP_HOST) {
        const vToken = randomBytes(32).toString('hex');
        const vHash = createHash('sha256').update(vToken).digest('hex');

        await tx.insert(emailVerifications).values({
          userId: user.id,
          tokenHash: vHash,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }).then(() => {
          const verifyUrl = `${process.env.NEXT_PUBLIC_APP_URL}/auth/verify-email?token=${vToken}`;
          // #3045: sendEmail never throws — it resolves {success:false}, so
          // the old .catch() was dead code and a rejected verification email
          // was silent. Keep it fire-and-forget (awaiting here would hold the
          // transaction open across an external HTTP call), but check result.
          void sendEmail({
            to: email,
            subject: 'Verify your email address — NuCRM',
            html: renderEmailLayout({ bodyHtml: `<p>Welcome to NuCRM! Click the link below to verify your email address:</p><a href="${verifyUrl}">${verifyUrl}</a><p>This link expires in 24 hours.</p>` }),
          }).then((result) => {
            if (!result.success) devLogger.error(new Error(result.error ?? 'provider failure'), '[auth/signup] Verification email NOT sent');
          });
        }).catch((err: unknown) => devLogger.error(err as Error, '[auth/signup] Failed to create verification token'));
      }
    });

    const signupCsrfToken = generateCsrfToken();
    const signupResponse = NextResponse.json({ ok:true, user:{ id:user.id, email:user.email, full_name:user.fullName }, tenant:{ id:tenant.id, name:tenant.name, slug:tenant.slug } }, { status:201 });
    signupResponse.headers.append('Set-Cookie', makeSessionCookieString(token, undefined, requestIsHttps(request)));
    signupResponse.headers.append('Set-Cookie', setCsrfCookie(signupCsrfToken, cookieSecureForRequest(request)));

    // Send Discord/Slack webhook notification (fire-and-forget)
    sendWebhookNotification({
      title: '🎉 New User Signed Up',
      message: `**${user.fullName}** (${user.email}) joined\nWorkspace: **${tenant.name}** (\`${tenant.slug}\`)`,
      color: '#10b981',
      url: `${process.env.NEXT_PUBLIC_APP_URL}/tenant`,
    }).catch((e) => { logger.error('[auth/signup] Webhook notification failed', { error: e instanceof Error ? e.message : String(e) }); });

    // Send Telegram notification if user configured it (fire-and-forget)
    sendTelegram({
      botToken: process.env['TELEGRAM_BOT_TOKEN'] || '',
      chatId: process.env['TELEGRAM_CHAT_ID'] || '',
      title: '🎉 New User Signed Up',
      // #1297: never send the raw email to Telegram — its servers (and any bot
      // infra in transit) may log the message body. Redact to first-char+domain.
      message: `${user.fullName} (${redactEmail(user.email)}) joined\nWorkspace: ${tenant.name} (${tenant.slug})`,
      icon: '🟢',
      url: `${process.env.NEXT_PUBLIC_APP_URL}/tenant`,
    }).catch((e) => { logger.error('[auth/signup] Telegram notification failed', { error: e instanceof Error ? e.message : String(e) }); });

    return signupResponse;
  } catch (err) {
    if (err instanceof InvalidJsonBodyError) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    devLogger.error(err as Error, '[auth/signup]');
    return NextResponse.json({ error: 'Signup failed. Please try again.' }, { status:500 });
  }
}
