/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4771 — the deals page pinned every read to the default pipeline, so deals in
 * any other pipeline were invisible even though the model supports many.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { selectPipeline } from '@/app/tenant/deals/pipeline-selection';
import type { DealPipelineOption } from '@/app/tenant/deals/types';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

const pipelines: DealPipelineOption[] = [
  { id: 'p-default', name: 'Sales', isDefault: true },
  { id: 'p-enterprise', name: 'Enterprise', isDefault: false },
];

describe('#4771 deals across pipelines', () => {
  it('shows the requested pipeline, then the default, then the first', () => {
    expect(selectPipeline(pipelines, 'p-enterprise')?.id).toBe('p-enterprise');
    expect(selectPipeline(pipelines, 'missing')?.id).toBe('p-default');
    expect(selectPipeline(pipelines)?.id).toBe('p-default');
    expect(selectPipeline([pipelines[1]!], null)?.id).toBe('p-enterprise');
    expect(selectPipeline([], 'p-enterprise')).toBeNull();
  });

  it('the page reads every pipeline and filters deals by the selected one', () => {
    const page = read('app/tenant/deals/page.tsx');
    expect(page).toContain('selectPipeline(pipelinesList, sp.pipeline)');
    expect(page).toContain('eq(deals.pipelineId, selectedPipelineId)');
    expect(page).not.toMatch(/eq\(pipelines\.isDefault, true\)\)\s*\.orderBy\(asc\(dealStages\.order\)\)/);
  });

  it('the client renders a pipeline selector', () => {
    const client = read('app/tenant/deals/deals-page-client.tsx');
    expect(client).toContain('aria-label="Pipeline"');
    expect(client).toContain('router.push(`${pathname}?pipeline=');
  });
});
