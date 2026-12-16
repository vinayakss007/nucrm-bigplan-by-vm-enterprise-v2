/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

import type { DealPipelineOption } from './types';

/**
 * Which pipeline a page shows (#4771): the requested one when it exists,
 * otherwise the tenant's default, otherwise the first.
 *
 * Pure so the fallback order is unit-tested instead of living in a page that
 * cannot render without a database.
 */
export function selectPipeline(
  pipelines: DealPipelineOption[],
  requestedId?: string | null,
): DealPipelineOption | null {
  if (pipelines.length === 0) return null;
  return pipelines.find((pipeline) => pipeline.id === requestedId)
    ?? pipelines.find((pipeline) => pipeline.isDefault)
    ?? pipelines[0]!;
}
