/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { tenants, users, activities } from '@/drizzle/schema';
import { eq, and, lt, sql, notExists, inArray } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { withSecurityContext } from '@/lib/db/rls';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeHtml } from '@/lib/email/escape-html';

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'trial-check' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:trial-check', 3600);
  if (refusal) return refusal;
  try {
    let expired=0, warned=0, emailsRejected=0, markerFailures=0;

    // 1. Expire trials that ended
    //
    // This also needs the platform context. `tenants` is RLS-forced, and lib/db/pool.ts
    // normalises every pooled checkout with app.is_super_admin='false', so on the bare
    // `db` handle the UPDATE matched zero rows: not an error, a silent no-op that left
    // expired trials marked 'trialing' forever. Migration 0100 added the super-admin
    // UPDATE policy this now satisfies (verified: rowCount 0 -> 1).
    const justExpired = await withSecurityContext((tx) => tx.update(tenants)
      .set({ status: 'trial_expired' })
      .where(and(
        eq(tenants.status, 'trialing'),
        lt(tenants.trialEndsAt, new Date())
      ))
      .returning({
        id: tenants.id,
        name: tenants.name,
        billingEmail: tenants.billingEmail,
        ownerId: tenants.ownerId
      }));

    if (justExpired.length > 0) {
      const tenantIds = justExpired.map(t => t.id);
      const owners = await db.select({
        id: tenants.id,
        ownerEmail: users.email,
        ownerName: users.fullName
      })
      .from(tenants)
      .leftJoin(users, eq(users.id, tenants.ownerId))
      .where(inArray(tenants.id, tenantIds));

      const ownersMap = new Map(owners.map(o => [o.id, o]));

      for (const t of justExpired) {
        const owner = ownersMap.get(t.id);
        const to = t.billingEmail || owner?.ownerEmail;
        if (!to) continue;
        // #3045: sendEmail resolves {success:false} instead of throwing, so
        // the old .catch() never fired and expired++ was counted even when the
        // provider rejected. Count only delivered notices.
        const result = await sendEmail({
          to,
          subject: `Your NuCRM trial has ended — upgrade to keep access`,
          html: renderEmailLayout({ title: 'Your free trial has ended', bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
              <h2 style="color:#111827">Your free trial has ended</h2>
              <p style="color:#6b7280">Hi ${escapeHtml(String(owner?.ownerName||'there'))}, your ${escapeHtml(String(t.name))} workspace trial has expired.</p>
              <p style="color:#6b7280">Your data is safe — upgrade within 30 days to regain full access.</p>
              <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/settings/billing" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">Upgrade Now →</a>
            </div>` }),
          text: `Your NuCRM trial for ${t.name} has ended. Upgrade: ${process.env.NEXT_PUBLIC_APP_URL}/tenant/settings/billing`,
        });
        if (!result.success) {
          emailsRejected++;
          void logError({ error: new Error(`Trial-expiry email rejected: ${result.error ?? 'provider failure'}`), context: 'cron/trial-check expiry email' });
          continue;
        }
        expired++;
      }
    }

    // 2. Warn 3 days before expiry
    //
    // This runs under the platform context, not the bare pool. `activities` is
    // tenant-scoped by RLS and a cron has no tenant to pin, so on the plain pool
    // the dedup subquery could never see a prior marker AND the marker INSERT
    // below died with 42501 — caught and logged, never surfaced. Together those
    // two meant every run re-mailed every trialing tenant. Reads here only
    // widen to what this job already needs; nothing tenant-authored runs inside.
    const expiringSoon = await withSecurityContext((tx) => tx.select({
      id: tenants.id,
      name: tenants.name,
      billingEmail: tenants.billingEmail,
      trialEndsAt: tenants.trialEndsAt,
      ownerEmail: users.email,
      ownerName: users.fullName,
      ownerId: tenants.ownerId
    })
    .from(tenants)
    .leftJoin(users, eq(users.id, tenants.ownerId))
    .where(and(
      eq(tenants.status, 'trialing'),
      sql`${tenants.trialEndsAt} BETWEEN now() AND now() + interval '3 days 1 hour'`,
      notExists(
        // EXISTS discards the target list, so naming one column costs the query
        // nothing and keeps the sweep off `SELECT *` of the activity row.
        tx.select({ id: activities.id })
          .from(activities)
          .where(and(
            eq(activities.tenantId, tenants.id),
            eq(activities.eventType, 'trial_warning'),
            sql`${activities.createdAt} > now() - interval '4 days'`
          ))
      )
    )));

    for (const t of expiringSoon) {
      if (!t.trialEndsAt) continue;
      const daysLeft = Math.max(1, Math.ceil((new Date(t.trialEndsAt).getTime()-Date.now())/86400000));
      const to = t.billingEmail || t.ownerEmail;
      // #3045: a rejected send must NOT write the dedup marker — the marker
      // suppressed retries for 4 days, so one provider failure silently
      // un-warned a trialing tenant for the whole warning window.
      let rejected = false;
      if (to) {
        const result = await sendEmail({
          to,
          subject: `⏰ Your NuCRM trial expires in ${daysLeft} day${daysLeft>1?'s':''}`,
          html: renderEmailLayout({ title: `Trial expires in ${daysLeft} day${daysLeft>1?'s':''}`, bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
            <h2 style="color:#d97706">Trial expiring in ${daysLeft} day${daysLeft>1?'s':''}</h2>
            <p style="color:#6b7280">Hi ${escapeHtml(String(t.ownerName||'there'))}, your ${escapeHtml(String(t.name))} workspace trial ends in ${daysLeft} day${daysLeft>1?'s':''}.</p>
            <p style="color:#6b7280">Upgrade now to keep all your data and team access.</p>
            <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/settings/billing" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;margin-top:16px">View Plans →</a>
          </div>` }),
          text: `Your NuCRM trial for ${t.name} expires in ${daysLeft} day(s). Upgrade: ${process.env.NEXT_PUBLIC_APP_URL}/tenant/settings/billing`,
        });
        if (!result.success) {
          emailsRejected++;
          rejected = true;
          void logError({ error: new Error(`Trial warning email rejected: ${result.error ?? 'provider failure'}`), context: 'cron/trial-check warn email' });
        } else {
          warned++;
        }
      }
      if (rejected) continue;
      // Mark warned. The dedup marker must be written UNCONDITIONALLY: it does
      // not depend on ownerId. activities.userId is nullable (references users
      // with onDelete 'set null'), so owner-less tenants get a tenant-scoped
      // marker with userId null. Without this, tenants with a null ownerId were
      // warned every single run because the notExists dedup check never found a
      // prior marker. Same reason it runs in its own platform context: on the
      // bare pool this INSERT was refused by RLS (42501) and only ever showed up
      // in error_logs, so the marker was never written for any tenant at all.
      await withSecurityContext((tx) => tx.insert(activities).values({
        tenantId: t.id,
        userId: t.ownerId ?? null,
        eventType: 'trial_warning',
        description: `Trial warning sent - ${daysLeft} days left`,
        entityType: 'tenant',
        entityId: t.id,
        action: 'trial_warning'
      })).catch((err) => { markerFailures++; return logError({ error: err, context: 'trial-check:dedup-insert' }); });
    }

    // A failed marker means the tenant is re-warned next run (duplicate
    // email) — logged, but it is still failed work: count it in ok.
    return NextResponse.json({ ok: emailsRejected === 0 && markerFailures === 0, expired, warned, emails_rejected: emailsRejected, marker_failures: markerFailures });
 
  } catch (err) { 
    void logError({ error: err, context: 'cron/trial-check' });
    return apiError(err); 
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('trial-check', cronRouteHandler);
