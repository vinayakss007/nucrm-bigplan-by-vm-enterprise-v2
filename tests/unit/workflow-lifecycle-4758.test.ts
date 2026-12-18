/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4758 — workflows had no versioning/publish, no re-enrollment control and no
 * goal/exit condition: edits went live immediately and every matching event
 * re-ran every record.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  goalMet,
  publishSnapshot,
  readPublishedSnapshot,
  readTriggerPolicy,
} from '@/lib/automation/workflow-snapshot';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4758 workflow lifecycle', () => {
  it('publishes an immutable snapshot with an increasing version', () => {
    const first = publishSnapshot(
      {},
      { nodes: [{ id: 'n1' }], edges: [], triggerConfig: { entity: 'contact', event: 'created' } },
      new Date('2026-12-16T09:00:00Z'),
    );
    expect(first.snapshot.version).toBe(1);
    expect(readPublishedSnapshot(first.metadata)?.nodes).toEqual([{ id: 'n1' }]);

    const second = publishSnapshot(
      first.metadata,
      { nodes: [], edges: [], triggerConfig: {} },
      new Date('2026-12-16T10:00:00Z'),
    );
    expect(second.snapshot.version).toBe(2);
    expect(second.metadata['published']).toMatchObject({ version: 2 });
  });

  it('ignores malformed snapshots', () => {
    expect(readPublishedSnapshot(null)).toBeNull();
    expect(readPublishedSnapshot({ published: { nodes: [], edges: [] } })).toBeNull();
    expect(readPublishedSnapshot({
      published: { nodes: [], edges: [], version: 1, publishedAt: 'x' },
    })?.version).toBe(1);
  });

  it('reads the trigger policy with safe defaults', () => {
    expect(readTriggerPolicy({})).toEqual({ allowReenrollment: true, goal: null });
    expect(readTriggerPolicy({
      allow_reenrollment: false,
      goal: { field: 'stage', operator: 'equals', value: 'won' },
    })).toEqual({
      allowReenrollment: false,
      goal: { field: 'stage', operator: 'equals', value: 'won' },
    });
    expect(readTriggerPolicy({ goal: { field: '   ' } }).goal).toBeNull();
  });

  it('evaluates the exit goal against trigger data', () => {
    expect(goalMet({ field: 'stage', operator: 'equals', value: 'won' }, { stage: 'won' })).toBe(true);
    expect(goalMet({ field: 'deal.stage', operator: 'equals', value: 'won' }, { deal: { stage: 'won' } })).toBe(true);
    expect(goalMet({ field: 'stage', operator: 'equals', value: 'won' }, { stage: 'open' })).toBe(false);
  });

  it('production runs use the snapshot while Run/Test use the draft', () => {
    const executor = read('lib/automation/workflow-executor.ts');
    expect(executor).toContain('readPublishedSnapshot(workflow.metadata)');
    expect(executor).toContain('useDraft');
    for (const route of ['app/api/tenant/workflows/[id]/run/route.ts', 'app/api/tenant/workflows/[id]/test/route.ts']) {
      expect(read(route), route).toContain('useDraft: true');
    }
  });

  it('dispatch enforces re-enrollment and the goal, and a publish route exists', () => {
    const dispatch = read('lib/automation/dispatch.ts');
    expect(dispatch).toContain('readTriggerPolicy(workflow.triggerConfig)');
    expect(dispatch).toContain('hasPreviousExecution(payload, workflow.id)');
    expect(read('app/api/tenant/workflows/[id]/publish/route.ts')).toContain('publishSnapshot');
    expect(read('components/tenant/workflow-builder.tsx')).toContain('WorkflowTriggerPolicy');
  });
});
