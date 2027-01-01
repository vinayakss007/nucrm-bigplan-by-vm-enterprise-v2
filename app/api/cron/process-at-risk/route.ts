/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { logError } from '@/lib/errors-server';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { and, isNull, sql } from 'drizzle-orm';
import { getAtRiskDeals, AtRiskResult } from '@/lib/ai/at-risk';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { formatCurrency } from '@/lib/utils';
import { apiError } from '@/lib/api-error';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { apiFail } from '@/lib/api/api-envelope';
import { escapeHtml } from '@/lib/email/escape-html';

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'process-at-risk' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard (#1422): skip when another scheduler
  // instance already fired this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:process-at-risk', 3600);
  if (refusal) return refusal;

  try {
    // 1. Fetch all active tenants. `tenants` carries tenants_read_all (USING
    // true), so this read is fine unscoped and stays the job's own eligibility
    // list — only active/trialing tenants get a digest, exactly as before.
    const activeTenants = await db.select({ id: tenants.id })
      .from(tenants)
      .where(and(isNull(tenants.deletedAt), sql`${tenants.status} IN ('active', 'trialing')`));
    const eligibleTenantIds = new Set(activeTenants.map((t) => t.id));

    let tenantsProcessed = 0;
    let totalDealsFlagged = 0;
    let totalEmailsSent = 0;
    let emailsRejected = 0;

    // at_risk_rules (and contacts/companies, which getAtRiskDeals joins) enforce
    // a plain tenant_isolation policy with no super-admin branch, so on the bare
    // pool this job found no rules and no RLS-visible deals and mailed nobody
    // while reporting ok. The digest has to be built once per tenant under that
    // tenant's own context — see lib/cron/tenant-scope.ts.
    const sweep = await sweepTenants('cron/process-at-risk', async (tenantId) => {
      if (!eligibleTenantIds.has(tenantId)) return;
      tenantsProcessed++;

      // 2. Get at-risk deals for this tenant
      const atRiskDeals = await getAtRiskDeals(tenantId);
      if (atRiskDeals.length === 0) return;

      totalDealsFlagged += atRiskDeals.length;

      // 3. Group deals by assignee to send consolidated emails
      const byAssignee: Record<string, { email: string, name: string, deals: AtRiskResult[] }> = {};
      
      for (const deal of atRiskDeals) {
        if (!deal.assignedTo || !deal.assignedEmail) continue;
        
        if (!byAssignee[deal.assignedTo]) {
          byAssignee[deal.assignedTo] = {
            email: deal.assignedEmail,
            name: deal.assignedName || 'Sales Hero',
            deals: []
          };
        }
        byAssignee[deal.assignedTo]!.deals.push(deal);
      }

      // 4. Send emails to each assignee
      for (const assigneeId in byAssignee) {
        const { email, name, deals } = byAssignee[assigneeId]!;
        
        // #2998: the old `.catch()` on this promise could never fire for a
        // provider rejection — sendEmail resolves with {success:false} instead
        // of throwing — and the digest was still counted as sent.
        try {
          const result = await sendEmail({
          to: email, tenantId: tenantId,
          subject: `⚠️ Daily Digest: ${deals.length} At-Risk Deals in your Pipeline`,
          html: renderEmailLayout({ title: `At-Risk Deals: ${deals.length}`, bodyHtml: `
            <div style="max-width: 600px; margin: 0 auto; padding: 20px; color: #374151;">
              <h2 style="color: #d97706; margin-bottom: 8px;">At-Risk Deals Warning</h2>
              <p style="font-size: 16px; margin-bottom: 24px;">Hi ${escapeHtml(String(name))}, NuCRM identified ${deals.length} deals in your pipeline that require immediate attention.</p>
              
              <div style="space-y: 16px;">
                ${deals.map(deal => `
                  <div style="border: 1px solid #e5e7eb; border-radius: 12px; padding: 16px; margin-bottom: 16px; background: #fffcf9;">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px;">
                      <div style="font-weight: bold; font-size: 16px; color: #111827;">${escapeHtml(String(deal.title))}</div>
                      <div style="font-weight: bold; color: #111827;">${formatCurrency(deal.amount)}</div>
                    </div>
                    <div style="font-size: 13px; color: #6b7280; margin-bottom: 12px;">
                      Stage: ${deal.stageName} | Contact: ${deal.contactName}
                    </div>
                    <ul style="margin: 0; padding-left: 20px; font-size: 13px; color: #b91c1c;">
                      ${deal.atRisk.reasons.map(r => `<li>${escapeHtml(String(r))}</li>`).join('')}
                    </ul>
                    <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/deals/${deal.id}" 
                       style="display: inline-block; margin-top: 12px; font-size: 13px; font-weight: 600; color: #7c3aed; text-decoration: none;">
                       View Deal →
                    </a>
                  </div>
                `).join('')}
              </div>

              <div style="margin-top: 32px; padding-top: 20px; border-top: 1px solid #e5e7eb; text-align: center;">
                <a href="${process.env.NEXT_PUBLIC_APP_URL}/tenant/ai/at-risk" 
                   style="background: #7c3aed; color: #fff; padding: 10px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px;">
                   Open At-Risk Dashboard
                </a>
              </div>
            </div>
          ` }),
          text: `Hi ${name}, you have ${deals.length} at-risk deals. View them at ${process.env.NEXT_PUBLIC_APP_URL}/tenant/ai/at-risk`
          });
          if (!result.success) {
            emailsRejected++;
            void logError({ error: result.error ?? 'provider rejection', context: 'cron/process-at-risk email', level: 'warning' });
          } else {
            totalEmailsSent++;
          }
        } catch (err) {
          emailsRejected++;
          void logError({ error: err, context: 'cron/process-at-risk email', level: 'warning' });
        }
      }
    });

    return NextResponse.json({
      ok: sweep.failed.length === 0 && emailsRejected === 0,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
      tenants_processed: tenantsProcessed,
      deals_flagged: totalDealsFlagged,
      emails_sent: totalEmailsSent,
      emails_rejected: emailsRejected
    });
 
 
  } catch (error) {
    void logError({ error, context: 'cron/process-at-risk' });
    return apiError(error, "Internal server error", 500);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('process-at-risk', cronRouteHandler);
