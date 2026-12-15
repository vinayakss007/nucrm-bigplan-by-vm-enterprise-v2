/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Token-limit resolution for the AI usage gate (#4513 split out of common.ts).
 * Pure reads of the budgets/limits/usage tables; common.ts owns the decisions.
 */
import { db } from '@/drizzle/db';
import { tokenBudgets, tenantTokenLimits, userTokenLimits } from '@/drizzle/schema/tokens';
import { aiUsageAggregated, aiUsageLogs } from '@/drizzle/schema';
import { eq, and, sql, gt } from 'drizzle-orm';

// ── Helper Functions ─────────────────────────────────────────────────────────

export async function getGlobalBudget(service: string) {
  const result = await db.query.tokenBudgets.findFirst({
    where: and(
      eq(tokenBudgets.service, service),
      eq(tokenBudgets.billingPeriod, sql`TO_CHAR(NOW(), 'YYYY-MM')`)
    )
  });

  const fallback: typeof tokenBudgets.$inferSelect = {
    id: '',
    service,
    monthlyBudgetCents: 0,
    currentMonthCents: 0,
    hardCapEnabled: true,
    alertAt50pct: true,
    alertAt80pct: true,
    alertAt100pct: true,
    softCapEnabled: true,
    billingPeriod: '',
    resetDay: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  };
  return result || fallback;
}

export async function getTenantLimits(tenantId: string) {
  return db.query.tenantTokenLimits.findFirst({
    where: eq(tenantTokenLimits.tenantId, tenantId)
  });
}

export async function getTenantUsage(tenantId: string, module: string) {
  const result = await db.query.aiUsageAggregated.findFirst({
    where: and(
      eq(aiUsageAggregated.tenantId, tenantId),
      eq(aiUsageAggregated.moduleName, module),
      eq(aiUsageAggregated.billingPeriod, sql`TO_CHAR(NOW(), 'YYYY-MM')`)
    )
  });

  return result ? { 
    monthly_count: result.count ?? 0, 
    monthly_cost_cents: result.costCents ?? 0 
  } : { monthly_count: 0, monthly_cost_cents: 0 };
}

 
 
export interface ModuleLimits {
  scoreMonthlyCnt: number | null;
  followupMonthlyCnt: number | null;
  whatsappMonthlyMsgs: number | null;
  voiceMonthlyMins: number | null;
  contentMonthlyGen: number | null;
  proposalMonthlyGen: number | null;
}

export function getLimitForModule(limits: ModuleLimits, module: string): number {
  const map: Record<string, number | null> = {
    'lead_scoring': limits.scoreMonthlyCnt,
    'revenue_agent': limits.followupMonthlyCnt,
    'whatsapp_agent': limits.whatsappMonthlyMsgs,
    'voice_agent': limits.voiceMonthlyMins,
    'content_gen': limits.contentMonthlyGen,
    'proposals': limits.proposalMonthlyGen,
  };
  return map[module] ?? -1;
}

export async function getUserLimits(tenantId: string, userId: string, module: string) {
  return db.query.userTokenLimits.findFirst({
    where: and(
      eq(userTokenLimits.tenantId, tenantId),
      eq(userTokenLimits.userId, userId),
      eq(userTokenLimits.module, module)
    )
  });
}

export async function getUserDailyUsage(tenantId: string, userId: string, module: string) {
  const results = await db.select({
    count: sql<number>`COUNT(*)`
  })
  .from(aiUsageLogs)
  .where(and(
    eq(aiUsageLogs.tenantId, tenantId),
    eq(aiUsageLogs.userId, userId),
    eq(aiUsageLogs.feature, module),
    gt(aiUsageLogs.createdAt, sql`NOW()::date`)
  ));

  return { count: Number(results[0]?.count || 0) };
}
