/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Workflow lifecycle state (#4758): published snapshots and trigger policy.
 *
 * Two independent concerns share this module because both live in the
 * workflow's JSONB and both have to be readable without a database:
 *
 *  - `metadata.published` is the last shipped graph. Production triggers run
 *    it; the builder's manual Run/Test runs the live draft instead, so editing
 *    cannot change behaviour under a running automation.
 *  - `trigger_config` carries `allow_reenrollment` and `goal` (an exit
 *    condition evaluated against the trigger payload before a run starts).
 */
import { evaluateCondition, getNestedValue } from './workflow-values';

export interface PublishedSnapshot {
  nodes: unknown[];
  edges: unknown[];
  triggerConfig: Record<string, unknown>;
  version: number;
  publishedAt: string;
}

export interface TriggerGoal {
  field: string;
  operator: string;
  value?: unknown;
}

export interface TriggerPolicy {
  allowReenrollment: boolean;
  goal: TriggerGoal | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function readPublishedSnapshot(metadata: unknown): PublishedSnapshot | null {
  const raw = asRecord(metadata)['published'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const version = Number(record['version']);
  if (!Array.isArray(record['nodes']) || !Array.isArray(record['edges'])) return null;
  if (!Number.isInteger(version) || version < 1) return null;
  if (typeof record['publishedAt'] !== 'string') return null;

  return {
    nodes: record['nodes'],
    edges: record['edges'],
    triggerConfig: asRecord(record['triggerConfig']),
    version,
    publishedAt: record['publishedAt'],
  };
}

/** The next snapshot (version + 1) and the metadata object to persist it in. */
export function publishSnapshot(
  metadata: unknown,
  live: { nodes: unknown[]; edges: unknown[]; triggerConfig: Record<string, unknown> },
  now: Date = new Date(),
): { snapshot: PublishedSnapshot; metadata: Record<string, unknown> } {
  const previous = readPublishedSnapshot(metadata);
  const snapshot: PublishedSnapshot = {
    nodes: live.nodes,
    edges: live.edges,
    triggerConfig: live.triggerConfig,
    version: (previous?.version ?? 0) + 1,
    publishedAt: now.toISOString(),
  };
  return { snapshot, metadata: { ...asRecord(metadata), published: snapshot } };
}

export function readTriggerPolicy(triggerConfig: unknown): TriggerPolicy {
  const config = asRecord(triggerConfig);

  const rawGoal = config['goal'];
  let goal: TriggerGoal | null = null;
  if (rawGoal && typeof rawGoal === 'object' && !Array.isArray(rawGoal)) {
    const record = rawGoal as Record<string, unknown>;
    const field = typeof record['field'] === 'string' ? record['field'].trim() : '';
    if (field) {
      goal = {
        field,
        operator: typeof record['operator'] === 'string' ? record['operator'] : 'equals',
        value: record['value'],
      };
    }
  }

  return { allowReenrollment: config['allow_reenrollment'] !== false, goal };
}

/** True when the trigger data already satisfies the workflow's exit goal. */
export function goalMet(goal: TriggerGoal, data: Record<string, unknown>): boolean {
  return evaluateCondition(getNestedValue(data, goal.field), goal.operator, goal.value);
}
