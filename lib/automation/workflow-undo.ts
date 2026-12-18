/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Undo for workflow runs (#4737).
 *
 * The executor already records one `workflow_action_logs` row per executed
 * action. Each row now also carries an `undo` record in `result` describing how
 * that action can be reversed (or why it cannot). This module turns those rows
 * back into operations, newest action first, and applies them tenant-scoped.
 *
 * Honesty rules:
 *  - an action that left the building (email/SMS/WhatsApp/webhook/notification)
 *    is recorded as irreversible and is never silently dropped;
 *  - a write we could not capture the previous state of is `unavailable`, not
 *    "undoable";
 *  - a reverse only applies when the row still looks like the run left it, so
 *    undoing an old run cannot clobber an edit made afterwards.
 *
 * No new table: the undo record lives in the existing `result` jsonb, and the
 * applied summary in the execution's `metadata`.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  callLogs,
  contacts,
  deals,
  tenants,
  tasks,
  workflowActionLogs,
  workflowExecutionLogs,
  workflowExecutions,
} from '@/drizzle/schema';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

/**
 * The slice of the client this module uses. Both the pool client and a
 * transaction satisfy it, so callers can hand in either without this module
 * importing `@/drizzle/db` (the ledger is exact, and a pure helper has no
 * business holding the pool).
 */
type Schema = typeof import('@/drizzle/schema');
export type UndoDb = Pick<NodePgDatabase<Schema>, 'select' | 'update' | 'insert'>;

/** A captured way to reverse one action, stored in `workflow_action_logs.result.undo`. */
export type UndoRecord =
  | { kind: 'irreversible'; reason: string }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'delete_task'; taskId: string }
  | { kind: 'delete_deal'; dealId: string }
  | { kind: 'delete_call_log'; callLogId: string }
  | {
      kind: 'restore_contact_fields';
      contactId: string;
      fields: Record<string, { previous: unknown; applied: unknown }>;
    }
  | { kind: 'remove_contact_tag'; contactId: string; tag: string; previousTags: string[] }
  | { kind: 'restore_contact_assignee'; contactId: string; previous: string | null; applied: string | null };

export type UndoClass = 'reversible' | 'irreversible' | 'unavailable' | 'none' | 'undone';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The `undo` record of an action log's `result`, if it has one. */
export function readUndoRecord(result: unknown): UndoRecord | null {
  const record = asRecord(result);
  const undo = record ? asRecord(record['undo']) : null;
  return undo && typeof undo['kind'] === 'string' ? (undo as UndoRecord) : null;
}

/** The action type an action log recorded, for labels. */
export function readActionType(result: unknown): string {
  const record = asRecord(result);
  return typeof record?.['actionType'] === 'string' ? record['actionType'] : 'action';
}

/** Whether an action log has already been reversed. */
export function isUndone(result: unknown): boolean {
  const record = asRecord(result);
  return typeof record?.['undoneAt'] === 'string';
}

/** What the UI should say about one action log. */
export function classifyUndo(result: unknown): { kind: UndoClass; reason?: string } {
  if (isUndone(result)) return { kind: 'undone' };
  const record = readUndoRecord(result);
  if (!record) return { kind: 'none' };
  if (record.kind === 'irreversible') return { kind: 'irreversible', reason: record.reason };
  if (record.kind === 'unavailable') return { kind: 'unavailable', reason: record.reason };
  return { kind: 'reversible' };
}

export interface ActionLogSnapshot {
  id: string;
  status: string;
  result: unknown;
}

export interface PlannedUndo {
  logId: string;
  actionType: string;
  undo: UndoRecord;
  /** The raw `result`, so marking it undone keeps what it already said. */
  result: unknown;
}

export interface UndoPlan {
  /** Newest first: the reverse order the actions ran in. */
  steps: PlannedUndo[];
  irreversible: { logId: string; actionType: string; reason: string }[];
  unavailable: { logId: string; actionType: string; reason: string }[];
  alreadyUndone: number;
  /** Failed or unlabelled actions: nothing trustworthy to reverse. */
  ignored: number;
}

/** Pure: what an undo of this run would do, without touching the database. */
export function planUndo(logs: readonly ActionLogSnapshot[]): UndoPlan {
  const plan: UndoPlan = { steps: [], irreversible: [], unavailable: [], alreadyUndone: 0, ignored: 0 };
  for (let i = logs.length - 1; i >= 0; i--) {
    const log = logs[i];
    if (!log) continue;
    // A failed action has no recorded success to reverse; a partially applied
    // failure is exactly what it says it is.
    if (log.status !== 'success') {
      plan.ignored++;
      continue;
    }
    if (isUndone(log.result)) {
      plan.alreadyUndone++;
      continue;
    }
    const record = readUndoRecord(log.result);
    const actionType = readActionType(log.result);
    if (!record) {
      plan.ignored++;
      continue;
    }
    if (record.kind === 'irreversible') {
      plan.irreversible.push({ logId: log.id, actionType, reason: record.reason });
    } else if (record.kind === 'unavailable') {
      plan.unavailable.push({ logId: log.id, actionType, reason: record.reason });
    } else {
      plan.steps.push({ logId: log.id, actionType, undo: record, result: log.result });
    }
  }
  return plan;
}

export interface UndoOutcome {
  status: 'undone' | 'skipped';
  reason?: string;
}

/** Values compared as JSON: the log is JSONB, so a Date comes back a string. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

async function softDeleteById(
  dbOrTx: UndoDb,
  table: typeof tasks | typeof deals | typeof callLogs,
  id: string,
  tenantId: string,
  what: string,
): Promise<UndoOutcome> {
  const rows = await dbOrTx
    .update(table)
    .set({ deletedAt: new Date() })
    .where(and(eq(table.id, id), eq(table.tenantId, tenantId), isNull(table.deletedAt)))
    .returning({ id: table.id });
  return rows.length > 0 ? { status: 'undone' } : { status: 'skipped', reason: `the ${what} is already gone` };
}

/** Apply one reverse, tenant-scoped. */
export async function applyUndoStep(
  dbOrTx: UndoDb,
  tenantId: string,
  undo: UndoRecord,
): Promise<UndoOutcome> {
  switch (undo.kind) {
    case 'irreversible':
    case 'unavailable':
      return { status: 'skipped', reason: undo.reason };

    case 'delete_task':
      return softDeleteById(dbOrTx, tasks, undo.taskId, tenantId, 'task');

    case 'delete_call_log':
      return softDeleteById(dbOrTx, callLogs, undo.callLogId, tenantId, 'call log');

    case 'delete_deal': {
      const outcome = await softDeleteById(dbOrTx, deals, undo.dealId, tenantId, 'deal');
      if (outcome.status === 'undone') {
        await dbOrTx
          .update(tenants)
          .set({ currentDeals: sql`GREATEST(COALESCE(${tenants.currentDeals}, 0) - 1, 0)` })
          .where(eq(tenants.id, tenantId));
      }
      return outcome;
    }

    case 'remove_contact_tag': {
      const [contact] = await dbOrTx
        .select({ tags: contacts.tags })
        .from(contacts)
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
        .limit(1);
      if (!contact) return { status: 'skipped', reason: 'the contact is gone' };
      const tags = contact.tags ?? [];
      // Only the exact tag list the run left behind: a tag set edited since is
      // somebody else's change, and undoing over it would drop their work.
      if (!sameValue(tags, [...undo.previousTags, undo.tag])) {
        return { status: 'skipped', reason: 'the contact tags changed after this run' };
      }
      await dbOrTx
        .update(contacts)
        .set({ tags: undo.previousTags, updatedAt: new Date() })
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId)));
      return { status: 'undone' };
    }

    case 'restore_contact_assignee': {
      const [contact] = await dbOrTx
        .select({ assignedTo: contacts.assignedTo })
        .from(contacts)
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
        .limit(1);
      if (!contact) return { status: 'skipped', reason: 'the contact is gone' };
      if (!sameValue(contact.assignedTo ?? null, undo.applied)) {
        return { status: 'skipped', reason: 'the assignee changed after this run' };
      }
      await dbOrTx
        .update(contacts)
        .set({ assignedTo: undo.previous, updatedAt: new Date() })
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId)));
      return { status: 'undone' };
    }

    case 'restore_contact_fields': {
      const [contact] = await dbOrTx
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
        .limit(1);
      if (!contact) return { status: 'skipped', reason: 'the contact is gone' };
      const row = contact as Record<string, unknown>;
      const restore: Record<string, unknown> = {};
      const changed: string[] = [];
      for (const [field, change] of Object.entries(undo.fields)) {
        if (sameValue(row[field], change.applied)) restore[field] = change.previous;
        else changed.push(field);
      }
      if (Object.keys(restore).length === 0) {
        return { status: 'skipped', reason: `the contact's ${changed.join(', ')} changed after this run` };
      }
      await dbOrTx
        .update(contacts)
        .set({ ...restore, updatedAt: new Date() })
        .where(and(eq(contacts.id, undo.contactId), eq(contacts.tenantId, tenantId)));
      return changed.length > 0
        ? { status: 'undone', reason: `left ${changed.join(', ')} alone: changed after this run` }
        : { status: 'undone' };
    }
  }
}

export interface UndoStepOutcome {
  actionType: string;
  outcome: 'undone' | 'skipped';
  reason?: string;
}

export interface UndoSummary {
  /** ISO-8601 of when the undo ran. */
  at: string;
  by: string | null;
  undone: number;
  skipped: number;
  irreversible: number;
  alreadyUndone: number;
  steps: UndoStepOutcome[];
}

export type UndoRefusal = 'not_found' | 'running';

export interface UndoResult {
  refused?: UndoRefusal;
  summary?: UndoSummary;
}

/**
 * Reverse the reversible actions of one finished run, newest first.
 *
 * The caller owns the transaction and the execution row is locked FOR UPDATE
 * first, so two undo requests cannot both read the same un-undone logs.
 */
export async function undoWorkflowExecution(
  dbOrTx: UndoDb,
  { executionId, tenantId, userId, now = new Date() }: {
    executionId: string;
    tenantId: string;
    userId?: string;
    now?: Date;
  },
): Promise<UndoResult> {
  const [execution] = await dbOrTx
    .select({ id: workflowExecutions.id, status: workflowExecutions.status, metadata: workflowExecutions.metadata })
    .from(workflowExecutions)
    .where(and(eq(workflowExecutions.id, executionId), eq(workflowExecutions.tenantId, tenantId)))
    .for('update')
    .limit(1);
  if (!execution) return { refused: 'not_found' };
  // A live run may still be writing actions; a suspended wait may resume in
  // the same instant. Undo is for terminal runs only.
  if (execution.status === 'running') return { refused: 'running' };

  const logs = await dbOrTx
    .select({ id: workflowActionLogs.id, status: workflowActionLogs.status, result: workflowActionLogs.result })
    .from(workflowActionLogs)
    .where(and(eq(workflowActionLogs.executionId, executionId), eq(workflowActionLogs.tenantId, tenantId)))
    .orderBy(asc(workflowActionLogs.createdAt));

  const plan = planUndo(logs);
  const steps: UndoStepOutcome[] = [];
  for (const step of plan.steps) {
    const outcome = await applyUndoStep(dbOrTx, tenantId, step.undo);
    if (outcome.status === 'undone') {
      const result = asRecord(step.result) ?? {};
      await dbOrTx
        .update(workflowActionLogs)
        .set({ result: { ...result, undoneAt: now.toISOString(), undoneBy: userId ?? null } })
        .where(and(eq(workflowActionLogs.id, step.logId), eq(workflowActionLogs.tenantId, tenantId)));
    }
    steps.push({ actionType: step.actionType, outcome: outcome.status, ...(outcome.reason ? { reason: outcome.reason } : {}) });
  }

  const summary: UndoSummary = {
    at: now.toISOString(),
    by: userId ?? null,
    undone: steps.filter((s) => s.outcome === 'undone').length,
    skipped: steps.filter((s) => s.outcome === 'skipped').length,
    irreversible: plan.irreversible.length,
    alreadyUndone: plan.alreadyUndone,
    steps,
  };

  await dbOrTx
    .update(workflowExecutions)
    .set({ metadata: { ...(execution.metadata ?? {}), undo: summary } })
    .where(and(eq(workflowExecutions.id, executionId), eq(workflowExecutions.tenantId, tenantId)));

  await dbOrTx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId,
    tenantId,
    message:
      `Undo by ${userId ?? 'system'}: ${summary.undone} action(s) reversed, ` +
      `${summary.skipped} skipped, ${summary.irreversible} irreversible`,
    level: 'info',
    stepName: 'undo',
  });

  return { summary };
}
