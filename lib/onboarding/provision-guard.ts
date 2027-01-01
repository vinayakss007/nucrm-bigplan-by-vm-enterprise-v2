/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder4 #4 — POST /api/tenant/onboarding rebuilds the default pipeline: it
 * moves every deal on the old stages to the first new stage, deletes the old
 * stages, and merges away any extra default pipelines. Run on a live workspace
 * that collapses every open, won and lost deal into "Lead" with no record of
 * where each one was.
 *
 * The guard is "the default pipelines hold no deals", not the
 * `onboarding_complete` step: every signup path (lib/tenants/provision.ts,
 * lib/auth/api-handlers.ts) writes that step at account creation, so gating on
 * it would refuse the very first call too. With no deals on the stages being
 * replaced, the rebuild moves and loses nothing, so the first run is unchanged
 * and a re-run on a workspace in use is refused with 409.
 *
 * Soft-deleted deals count: they still reference the stage (the FK has no
 * ON DELETE action) and come back on restore.
 */
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '@/drizzle/db';
import { pipelines, dealStages, deals } from '@/drizzle/schema';

type DbOrTx = DbClient | Parameters<Parameters<DbClient['transaction']>[0]>[0];

export const ONBOARDING_PIPELINE_IN_USE = 'ONBOARDING_PIPELINE_IN_USE';
export const ONBOARDING_PIPELINE_IN_USE_MESSAGE =
  'Onboarding has already been applied: the default pipeline has deals, and re-running it would move them all to the first stage. Edit the pipeline in Settings instead.';

/** Thrown inside the provisioning transaction when the re-check fails. */
export class OnboardingPipelineInUseError extends Error {
  constructor() {
    super(ONBOARDING_PIPELINE_IN_USE_MESSAGE);
    this.name = 'OnboardingPipelineInUseError';
  }
}

/** True when any deal sits on a default pipeline or one of its stages. */
export async function defaultPipelineHasDeals(client: DbOrTx, tenantId: string): Promise<boolean> {
  const defaultPipelineIds = client
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.tenantId, tenantId), eq(pipelines.isDefault, true)));
  const defaultStageIds = client
    .select({ id: dealStages.id })
    .from(dealStages)
    .where(and(eq(dealStages.tenantId, tenantId), inArray(dealStages.pipelineId, defaultPipelineIds)));
  const [hit] = await client
    .select({ id: deals.id })
    .from(deals)
    .where(and(
      eq(deals.tenantId, tenantId),
      or(inArray(deals.stageId, defaultStageIds), inArray(deals.pipelineId, defaultPipelineIds)),
    ))
    .limit(1);
  return Boolean(hit);
}

/** Serialises concurrent provisioning calls for one tenant (held to commit). */
export async function lockOnboardingProvision(tx: DbOrTx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'onboarding-provision:' + tenantId}, 0))`);
}
