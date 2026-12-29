/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Next Actions read model (#4708).
 *
 * Pure shape + ordering shared by the API and the page. Each source (follow-ups,
 * tasks, replies, approvals, SLA breaches) stays responsible for its own owner
 * rule; this module only decides how the rows are presented and sorted.
 */

export type NextActionKind = 'follow_up' | 'task' | 'reply' | 'approval' | 'sla' | 'at_risk' | 'handoff';

export interface NextAction {
  id: string;
  kind: NextActionKind;
  title: string;
  subtitle: string | null;
  href: string;
  dueAt: string | null;
  priority: 'high' | 'medium' | 'low';
}

export interface SourceFailure {
  kind: NextActionKind;
  message: string;
}

export interface NextActionsResult {
  actions: NextAction[];
  counts: Record<NextActionKind, number>;
  failed: SourceFailure[];
  total: number;
}

export const NEXT_ACTION_KINDS: NextActionKind[] = ['follow_up', 'task', 'reply', 'approval', 'sla', 'at_risk', 'handoff'];

export const NEXT_ACTION_KIND_LABELS: Record<NextActionKind, string> = {
  follow_up: 'Follow-ups',
  task: 'Tasks',
  reply: 'Replies waiting',
  approval: 'Approvals',
  sla: 'SLA breaches',
  at_risk: 'At-risk deals',
  // Runtime audit G9: the customer said yes or owes money and nobody has acted.
  handoff: 'Stuck hand-offs',
};

export function emptyCounts(): Record<NextActionKind, number> {
  return { follow_up: 0, task: 0, reply: 0, approval: 0, sla: 0, at_risk: 0, handoff: 0 };
}

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/**
 * Overdue is high, due within a day is medium, anything later (or undated) is
 * low. Deterministic, no AI: the same row always gets the same priority.
 */
export function priorityFor(dueAt: Date | string | null | undefined, now: Date = new Date()): NextAction['priority'] {
  if (!dueAt) return 'low';
  const due = dueAt instanceof Date ? dueAt : new Date(dueAt);
  if (Number.isNaN(due.getTime())) return 'low';
  if (due.getTime() <= now.getTime()) return 'high';
  if (due.getTime() - now.getTime() <= 24 * 60 * 60 * 1000) return 'medium';
  return 'low';
}

/** Priority first, then earliest due, then kind/title so ties are stable. */
export function sortNextActions(actions: NextAction[]): NextAction[] {
  return [...actions].sort((a, b) => {
    const byPriority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (byPriority !== 0) return byPriority;
    const aDue = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
    const bDue = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
    if (aDue !== bDue) return aDue - bDue;
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return a.title.localeCompare(b.title);
  });
}

export function buildResult(actions: NextAction[], failed: SourceFailure[]): NextActionsResult {
  const counts = emptyCounts();
  for (const action of actions) counts[action.kind]++;
  return { actions: sortNextActions(actions), counts, failed, total: actions.length };
}
