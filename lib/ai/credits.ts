/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI Credits Management
 *
 * Two offering types for AI usage:
 *   1. Centralized: Super admin allocates token/credit budgets to tenants.
 *      Users consume from this pool. Usage tracked per tenant.
 *   2. Personal: Users add their own API keys. Tracked via ai_activity only.
 *
 * This module handles centralized credit checking, deduction, and ledger logging.
 */
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenantAiCredits, aiCreditsLedger, aiProviderSecrets, aiActivity } from '@/drizzle/schema/ai';
import { tenants } from '@/drizzle/schema/core';
import { and, eq, sql, desc } from 'drizzle-orm';

// The reserve/release half of the credit cap lives in ./credits-claim (the
// file-size ratchet in #1843 gave it nowhere to grow here). Re-exported so every
// existing `@/lib/ai/credits` import keeps working.
export { releaseCredits, reserveCredits, type CreditReservation } from './credits-claim';

export interface CreditBalance {
  allocatedTokens: number;
  usedTokens: number;
  remainingTokens: number;
  allocatedCostCents: number;
  usedCostCents: number;
  remainingCostCents: number;
  hardCapEnabled: boolean;
  softCapPct: number;
  status: string;
}

export interface CreditDeduction {
  success: boolean;
  balanceAfter: CreditBalance;
  error?: string;
}

/**
 * Get current billing period in YYYY-MM format.
 */
export function getCurrentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Check if a tenant has centralized credits enabled for a provider.
 */
export async function isCentralizedProvider(
  tenantId: string,
  provider: string,
): Promise<boolean> {
  const secret = await db.query.aiProviderSecrets.findFirst({
    where: and(
      eq(aiProviderSecrets.tenantId, tenantId),
      eq(aiProviderSecrets.provider, provider),
      eq(aiProviderSecrets.isCentralized, true),
    ),
  });
  return !!secret;
}

export function toCreditBalance(credits: {
  allocatedTokens: number;
  usedTokens: number;
  allocatedCostCents: number;
  usedCostCents: number;
  hardCapEnabled: boolean;
  softCapPct?: number | null;
  status: string;
} | null | undefined): CreditBalance {
  return {
    allocatedTokens: credits?.allocatedTokens ?? 0,
    usedTokens: credits?.usedTokens ?? 0,
    remainingTokens: (credits?.allocatedTokens ?? 0) - (credits?.usedTokens ?? 0),
    allocatedCostCents: credits?.allocatedCostCents ?? 0,
    usedCostCents: credits?.usedCostCents ?? 0,
    remainingCostCents: (credits?.allocatedCostCents ?? 0) - (credits?.usedCostCents ?? 0),
    hardCapEnabled: credits?.hardCapEnabled ?? true,
    softCapPct: credits?.softCapPct ?? 80,
    status: credits?.status ?? 'active',
  };
}

/**
 * Get or create credit balance for a tenant in the current period.
 */
export async function getCreditBalance(tenantId: string): Promise<CreditBalance> {
  const period = getCurrentPeriod();

  let credits = await db.query.tenantAiCredits.findFirst({
    where: and(
      eq(tenantAiCredits.tenantId, tenantId),
      eq(tenantAiCredits.billingPeriod, period),
    ),
  });

  // Auto-create if not exists (period rollover). #3081: the bare insert raced
  // the tenant_id_billing_period_key unique index — N concurrent first calls
  // of a month turned the losers into raw 23505s on an AI request.
  if (!credits) {
    [credits] = await db.insert(tenantAiCredits).values({
      tenantId,
      allocatedTokens: 0,
      usedTokens: 0,
      allocatedCostCents: 0,
      usedCostCents: 0,
      billingPeriod: period,
      hardCapEnabled: true,
      softCapPct: 80,
      status: 'active',
    }).onConflictDoNothing().returning();
    if (!credits) {
      credits = await db.query.tenantAiCredits.findFirst({
        where: and(
          eq(tenantAiCredits.tenantId, tenantId),
          eq(tenantAiCredits.billingPeriod, period),
        ),
      });
    }
  }

  return toCreditBalance(credits);
}

/**
 * Check if tenant has sufficient credits for an estimated call.
 * Returns true if call can proceed, false if blocked.
 */
export async function checkCredits(
  tenantId: string,
  estimatedTokens: number = 500,
): Promise<{ allowed: boolean; balance: CreditBalance; reason?: string }> {
  const balance = await getCreditBalance(tenantId);

  // If status is suspended, block all calls
  if (balance.status === 'suspended') {
    return { allowed: false, balance, reason: 'Account suspended by administrator' };
  }

  // If exhausted and hard cap enabled, block
  if (balance.status === 'exhausted' && balance.hardCapEnabled) {
    return { allowed: false, balance, reason: 'Credit balance exhausted. Contact administrator to allocate more tokens.' };
  }

  // Check remaining tokens
  if (balance.hardCapEnabled && balance.remainingTokens < estimatedTokens) {
    return {
      allowed: false,
      balance,
      reason: `Insufficient credits. Remaining: ${balance.remainingTokens.toLocaleString()} tokens, estimated needed: ${estimatedTokens.toLocaleString()}`,
    };
  }

  // Check cost cap
  if (balance.hardCapEnabled && balance.remainingCostCents <= 0 && balance.allocatedCostCents > 0) {
    return { allowed: false, balance, reason: 'Cost budget exhausted' };
  }

  return { allowed: true, balance };
}

/**
 * Deduct credits after a successful AI call.
 * Writes to ledger and updates tenant balance atomically.
 */
export async function deductCredits(params: {
  tenantId: string;
  userId: string | null;
  action: string;
  provider: string;
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  costCents: number;
  activityId: string | null;
  /** #3359: tokens `reserveCredits` already claimed for this call. */
  reservedTokens?: number;
}): Promise<CreditDeduction> {
  const period = getCurrentPeriod();
  const tokensUsed = params.tokensIn + params.tokensOut;
  const reserved = params.reservedTokens ?? 0;

  try {
    const balance = await db.transaction(async (tx) => {
      // Deduct from balance. `reserved` is subtracted because admission already
      // moved it into `used_tokens` (#3359) — the ledger below still records
      // the true usage.
      await tx
        .update(tenantAiCredits)
        .set({
          usedTokens: sql`${tenantAiCredits.usedTokens} + ${tokensUsed} - ${reserved}`,
          usedCostCents: sql`${tenantAiCredits.usedCostCents} + ${params.costCents}`,
          status: sql`CASE 
            WHEN ${tenantAiCredits.status} = 'suspended' THEN 'suspended'
            WHEN ${tenantAiCredits.allocatedTokens} - (${tenantAiCredits.usedTokens} + ${tokensUsed} - ${reserved}) <= 0 THEN 'exhausted'
            ELSE 'active'
          END`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(tenantAiCredits.tenantId, params.tenantId),
          eq(tenantAiCredits.billingPeriod, period),
        ));

      // Read back updated balance
      const [updated] = await tx
        .select()
        .from(tenantAiCredits)
        .where(and(
          eq(tenantAiCredits.tenantId, params.tenantId),
          eq(tenantAiCredits.billingPeriod, period),
        ))
        .limit(1);

      const b = updated!;
      const bal = {
        allocatedTokens: b.allocatedTokens,
        usedTokens: b.usedTokens,
        remainingTokens: b.allocatedTokens - b.usedTokens,
        allocatedCostCents: b.allocatedCostCents,
        usedCostCents: b.usedCostCents,
        remainingCostCents: b.allocatedCostCents - b.usedCostCents,
        hardCapEnabled: b.hardCapEnabled,
        softCapPct: b.softCapPct ?? 80,
        status: b.status,
      };

      // Log to ledger
      await tx.insert(aiCreditsLedger).values({
        tenantId: params.tenantId,
        userId: params.userId,
        action: params.action,
        provider: params.provider,
        model: params.model,
        tokensIn: params.tokensIn,
        tokensOut: params.tokensOut,
        tokensUsed,
        costCents: params.costCents,
        balanceAfterTokens: bal.remainingTokens,
        balanceAfterCostCents: bal.remainingCostCents,
        activityId: params.activityId,
        billingPeriod: period,
      });

      return bal;
    });

    return { success: true, balanceAfter: balance };
  } catch (err) {
    await logError({ error: err, context: 'ai-credits: deductCredits' });
    try {
      const balance = await getCreditBalance(params.tenantId);
      return { success: false, balanceAfter: balance, error: (err as Error).message };
    } catch {
      return { success: false, balanceAfter: {} as CreditBalance, error: (err as Error).message };
    }
  }
}

/**
 * Allocate credits to a tenant (super admin action).
 * Adds to existing allocation for the current period.
 */
export async function allocateCredits(params: {
  tenantId: string;
  allocatedBy: string;
  tokens: number;
  costCents?: number;
  hardCapEnabled?: boolean;
  softCapPct?: number;
  notes?: string;
}): Promise<CreditBalance> {
  const period = getCurrentPeriod();

  await db
    .insert(tenantAiCredits)
    .values({
      tenantId: params.tenantId,
      allocatedTokens: params.tokens,
      allocatedCostCents: params.costCents ?? 0,
      billingPeriod: period,
      hardCapEnabled: params.hardCapEnabled ?? true,
      softCapPct: params.softCapPct ?? 80,
      status: 'active',
      allocationNotes: params.notes,
      allocatedBy: params.allocatedBy,
      setBy: params.allocatedBy,
    })
    .onConflictDoUpdate({
      target: [tenantAiCredits.tenantId, tenantAiCredits.billingPeriod],
      set: {
        allocatedTokens: sql`${tenantAiCredits.allocatedTokens} + ${params.tokens}`,
        allocatedCostCents: sql`${tenantAiCredits.allocatedCostCents} + ${params.costCents ?? 0}`,
        hardCapEnabled: params.hardCapEnabled ?? true,
        softCapPct: params.softCapPct ?? 80,
        // #3081: topping up an exhausted pool re-activates it, but a
        // suspension is an admin enforcement — only `reactivate` clears it.
        status: sql`CASE WHEN ${tenantAiCredits.status} = 'suspended' THEN 'suspended' ELSE 'active' END`,
        allocationNotes: params.notes,
        allocatedBy: params.allocatedBy,
        setBy: params.allocatedBy,
        updatedAt: new Date(),
      },
    });

  return getCreditBalance(params.tenantId);
}

/**
 * #3081: set the enforcement status for the CURRENT period, creating the
 * row if none exists yet. The superadmin suspend used to be a bare UPDATE —
 * on a fresh billing period there is no row, zero rows changed, and the
 * route still answered success while the tenant's next AI call auto-created
 * an 'active' row. An upsert makes the intent unconditional.
 */
export async function setCreditStatus(
  tenantId: string,
  status: 'active' | 'suspended',
): Promise<void> {
  const period = getCurrentPeriod();
  await db.insert(tenantAiCredits).values({
    tenantId,
    allocatedTokens: 0,
    usedTokens: 0,
    allocatedCostCents: 0,
    usedCostCents: 0,
    billingPeriod: period,
    hardCapEnabled: true,
    softCapPct: 80,
    status,
  }).onConflictDoUpdate({
    target: [tenantAiCredits.tenantId, tenantAiCredits.billingPeriod],
    set: { status, updatedAt: new Date() },
  });
}

/**
 * Get usage history for a tenant (from ledger).
 */
export async function getCreditHistory(
  tenantId: string,
  limit: number = 50,
): Promise<Array<{
  id: string;
  action: string;
  provider: string;
  model: string | null;
  tokensUsed: number;
  costCents: number;
  balanceAfterTokens: number | null;
  createdAt: Date;
}>> {
  return db
    .select({
      id: aiCreditsLedger.id,
      action: aiCreditsLedger.action,
      provider: aiCreditsLedger.provider,
      model: aiCreditsLedger.model,
      tokensUsed: aiCreditsLedger.tokensUsed,
      costCents: aiCreditsLedger.costCents,
      balanceAfterTokens: aiCreditsLedger.balanceAfterTokens,
      createdAt: aiCreditsLedger.createdAt,
    })
    .from(aiCreditsLedger)
    .where(eq(aiCreditsLedger.tenantId, tenantId))
    .orderBy(desc(aiCreditsLedger.createdAt))
    .limit(limit);
}

/**
 * Get aggregated usage across all tenants (for super admin dashboard).
 */
export async function getAggregatedUsage(): Promise<Array<{
  tenantId: string;
  tenantName: string | null;
  allocatedTokens: number;
  usedTokens: number;
  remainingTokens: number;
  usedCostCents: number;
  totalAiCalls: number;
  successRate: number;
}>> {
  const period = getCurrentPeriod();
  // Build the first-of-month date as a single JS string so the ::date cast
  // applies to the whole bound parameter. Previously the template
  // `${period}-01::date` bound only the `YYYY-MM` string as a param, turning
  // `-01::date` into arithmetic on the param rather than a `'YYYY-MM-01'::date`
  // literal.
  const periodStart = `${period}-01`;

  // #4508: tenant names ride the main query (LEFT JOIN) and activity stats
  // come from ONE grouped aggregate — previously this issued two extra
  // queries per tenant (name lookup + activity count) via Promise.all.
  // No LIMIT added: rows are already one-per-tenant for the period (the
  // credits table), and the super-admin dashboard lists them all.
  const results = await db
    .select({
      tenantId: tenantAiCredits.tenantId,
      tenantName: tenants.name,
      allocatedTokens: tenantAiCredits.allocatedTokens,
      usedTokens: tenantAiCredits.usedTokens,
      usedCostCents: tenantAiCredits.usedCostCents,
    })
    .from(tenantAiCredits)
    .leftJoin(tenants, eq(tenants.id, tenantAiCredits.tenantId))
    .where(eq(tenantAiCredits.billingPeriod, period))
    .orderBy(desc(tenantAiCredits.usedTokens));

  const activityByTenant = new Map<string, { total: number; successful: number }>();
  if (results.length > 0) {
    const activityRows = await db
      .select({
        tenantId: aiActivity.tenantId,
        total: sql<number>`count(*)::int`,
        successful: sql<number>`count(*) filter (where status = 'success')::int`,
      })
      .from(aiActivity)
      .where(sql`${aiActivity.createdAt} >= ${periodStart}::date`)
      .groupBy(aiActivity.tenantId);
    for (const row of activityRows) activityByTenant.set(row.tenantId, row);
  }

  return results.map((r) => {
    const stats = activityByTenant.get(r.tenantId);
    const totalCalls = stats?.total ?? 0;
    const successCalls = stats?.successful ?? 0;

    return {
      tenantId: r.tenantId,
      tenantName: r.tenantName ?? null,
      allocatedTokens: r.allocatedTokens,
      usedTokens: r.usedTokens,
      remainingTokens: r.allocatedTokens - r.usedTokens,
      usedCostCents: r.usedCostCents,
      totalAiCalls: totalCalls,
      successRate: totalCalls > 0 ? Math.round((successCalls / totalCalls) * 100) : 0,
    };
  });
}
