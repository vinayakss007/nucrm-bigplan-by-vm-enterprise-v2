/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * One run history for both automation systems (#4737).
 *
 * `automation_runs` and `workflow_executions` are separate tables written by
 * separate engines, so the operator question "what ran and what failed?" had
 * two answers in two places (and no UI for either). This pure merge is the one
 * ordered list the page renders; the route does the tenant-scoped reads.
 */

export type RunSource = 'automation' | 'workflow';

export interface RunEntry {
  id: string;
  source: RunSource;
  name: string;
  status: string;
  trigger: string | null;
  /** ISO-8601. Entries without a parseable start are dropped. */
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  steps?: { completed: number; total: number };
}

export interface RunsPage {
  data: RunEntry[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** Newest first, deterministic on ties, paginated like the conversation stream. */
export function mergeRuns(
  entries: readonly RunEntry[],
  { limit, offset }: { limit: number; offset: number },
): RunsPage {
  const safeLimit = Math.min(Math.max(1, Number.isFinite(limit) ? Math.trunc(limit) : 50), 100);
  const safeOffset = Math.max(0, Number.isFinite(offset) ? Math.trunc(offset) : 0);

  const ordered = entries
    .map((entry) => ({ entry, time: Date.parse(entry.startedAt) }))
    .filter((row) => Number.isFinite(row.time))
    .sort((a, b) => b.time - a.time || `${a.entry.source}:${a.entry.id}`.localeCompare(`${b.entry.source}:${b.entry.id}`))
    .map((row) => row.entry);

  const data = ordered.slice(safeOffset, safeOffset + safeLimit);
  return {
    data,
    total: ordered.length,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + data.length < ordered.length,
  };
}
