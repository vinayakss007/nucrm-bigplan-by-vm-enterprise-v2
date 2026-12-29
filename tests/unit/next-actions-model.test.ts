import { describe, it, expect } from 'vitest';
import {
  buildResult,
  emptyCounts,
  NEXT_ACTION_KINDS,
  NEXT_ACTION_KIND_LABELS,
  priorityFor,
  sortNextActions,
  type NextAction,
} from '@/lib/next-actions/model';

const now = new Date('2026-12-15T12:00:00Z');
const action = (over: Partial<NextAction> = {}): NextAction => ({
  id: 'a1',
  kind: 'task',
  title: 'Do the thing',
  subtitle: null,
  href: '/tenant/tasks',
  dueAt: null,
  priority: 'low',
  ...over,
});

describe('next-actions model (#4708)', () => {
  it('derives priority deterministically from the due time', () => {
    expect(priorityFor('2026-12-15T11:00:00Z', now)).toBe('high'); // overdue
    expect(priorityFor('2026-12-15T20:00:00Z', now)).toBe('medium'); // within a day
    expect(priorityFor('2026-12-20T12:00:00Z', now)).toBe('low');
    expect(priorityFor(null, now)).toBe('low');
    expect(priorityFor('not-a-date', now)).toBe('low');
  });

  it('sorts by priority, then earliest due, then kind/title', () => {
    const sorted = sortNextActions([
      action({ id: 'low', priority: 'low', dueAt: '2026-12-20T00:00:00Z' }),
      action({ id: 'high-late', priority: 'high', dueAt: '2026-12-15T18:00:00Z' }),
      action({ id: 'high-early', priority: 'high', dueAt: '2026-12-15T09:00:00Z' }),
      action({ id: 'medium', priority: 'medium', dueAt: '2026-12-15T15:00:00Z' }),
    ]);
    expect(sorted.map((a) => a.id)).toEqual(['high-early', 'high-late', 'medium', 'low']);
  });

  it('counts per kind and carries the named failures through', () => {
    const result = buildResult(
      [
        action({ id: 't1', kind: 'task' }),
        action({ id: 't2', kind: 'task' }),
        action({ id: 'r1', kind: 'reply' }),
      ],
      [{ kind: 'sla', message: 'tickets.view not granted' }],
    );
    expect(result.counts.task).toBe(2);
    expect(result.counts.reply).toBe(1);
    expect(result.counts.sla).toBe(0);
    expect(result.total).toBe(3);
    expect(result.failed).toEqual([{ kind: 'sla', message: 'tickets.view not granted' }]);
  });

  it('every kind has a label and a zero count', () => {
    const counts = emptyCounts();
    for (const kind of NEXT_ACTION_KINDS) {
      expect(NEXT_ACTION_KIND_LABELS[kind]).toBeTruthy();
      expect(counts[kind]).toBe(0);
    }
    expect(NEXT_ACTION_KINDS).toContain('at_risk');
    // Runtime audit G9: accepted quotes with nothing downstream and overdue invoices.
    expect(NEXT_ACTION_KINDS).toContain('handoff');
  });
});
