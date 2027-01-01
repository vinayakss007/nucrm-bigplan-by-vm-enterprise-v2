/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/** Workflow Execution Engine: walks the builder graph (ReactFlow nodes/edges) and runs actions in order. */

import { waitDelayMs } from './wait-delay';
import { executeActionNode } from './workflow-action-node';
import { runSegment, runAfterCommit, type WalkState, type SegmentEnd, type WorkflowNode } from './workflow-segment';
import { WorkflowSuspended, INLINE_WAIT_MAX_MS, readWaitState } from './workflow-wait';
import { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  workflows,
  workflowExecutions,
  workflowExecutionLogs,
  contacts,
  deals,
} from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import {
  evaluateCondition,
  getNestedValue,
  withSnakeAliases,
} from './workflow-values';
import { captureError } from '@/lib/capture-error';
import { nodeData, nodeKind } from './workflow-node-shape';
import { readPublishedSnapshot } from './workflow-snapshot';
import { updateExecution } from './workflow-execution-status';
import {
  executeApprovalNode,
  failRejectedApproval,
  readApprovalDecision,
  type ApprovalDecision,
} from './workflow-approval';
import { sweepTenants } from '@/lib/cron/tenant-scope';

interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
}

interface ExecuteWorkflowOptions {
  tenantId: string;
  userId?: string;
  workflowId: string;
  contactId?: string;
  dealId?: string;
  inputData?: Record<string, unknown>;
  /** #4737: walk the graph and log what would happen, performing no side effects. */
  dryRun?: boolean;
  /** #4758: run the live draft (builder Run/Test) instead of the published snapshot. */
  useDraft?: boolean;
}

/**
 * Execute a workflow by ID, walking its node graph and running actions.
 * DB mutations run in transactions (one per segment between inline waits);
 * external sends are delivered after the transaction that queued them commits.
 */
export async function executeWorkflow(options: ExecuteWorkflowOptions): Promise<string> {
  const { tenantId, userId, workflowId, contactId, dealId, inputData = {}, dryRun = false, useDraft = false } = options;

  // Load workflow
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
    .limit(1);

  if (!workflow) throw new Error('Workflow not found');
  if (workflow.status !== 'active' && workflow.status !== 'draft') {
    throw new Error(`Workflow is ${workflow.status}`);
  }

  // Enrich context data
  const ctx: Record<string, unknown> = { ...withSnakeAliases(inputData), contact_id: contactId, deal_id: dealId, tenant_id: tenantId, user_id: userId, workflow_id: workflowId };

  // Load contact data if available.
  // SECURITY: scope by tenantId. contactId originates from the caller-supplied
  // trigger_entity_id (see app/api/tenant/workflows/[id]/run), so an id from
  // another tenant must never hydrate the context — otherwise send_email /
  // fire_webhook actions would exfiltrate cross-tenant PII.
  if (contactId) {
    const [contact] = await db
      .select()
      .from(contacts)
      // #3228 — this hydration is where `ctx.email` comes from, and `send_email` uses `ctx.email`
      // as its recipient, so every tenant workflow mailed a trashed contact on each trigger.
      .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
      .limit(1);
    if (contact) {
      ctx.contact = contact;
      ctx.first_name = contact.firstName;
      ctx.last_name = contact.lastName;
      ctx.email = contact.email;
      ctx.phone = contact.phone;
      ctx.company_name = '';
      ctx.assigned_to = contact.assignedTo;
    }
  }

  // Load deal data if available. SECURITY: scope by tenantId (see contact note above).
  if (dealId) {
    const [deal] = await db
      .select()
      .from(deals)
      .where(and(eq(deals.id, dealId), eq(deals.tenantId, tenantId), isNull(deals.deletedAt)))
      .limit(1);
    if (deal) {
      ctx.deal = deal;
      ctx.deal_title = deal.title;
      ctx.deal_value = deal.amount;
      ctx.stage = '';
    }
  }

  const snapshot = useDraft ? null : readPublishedSnapshot(workflow.metadata);
  const nodes = ((snapshot?.nodes ?? workflow.nodes) as WorkflowNode[]) || [];
  const edges = ((snapshot?.edges ?? workflow.edges) as WorkflowEdge[]) || [];

  // Build adjacency map
  const children = buildChildren(edges);

  // Create execution record (outside transaction so failed attempts are never lost)
  const [execution] = await db
    .insert(workflowExecutions)
    .values({
      workflowId,
      tenantId,
      contactId: contactId || null,
      leadId: null,
      status: 'running',
      inputData,
      startedAt: new Date(),
    })
    .returning({ id: workflowExecutions.id });

  if (!execution) throw new Error('Failed to create execution record');

  // Per-node failures are caught in executeActionNode; collect them for status (#3139).
  const walk: WalkState = {
    nodes, children, executionId: execution.id, tenantId, userId, ctx,
    visited: new Set(), actionFailures: [], dryRun, stack: [], outbox: [], delayMs: 0,
  };

  try {
    // The holder survives a transaction() that does not pass the callback's value through.
    const first: { end: SegmentEnd } = { end: 'finished' };
    await db.transaction(async (tx) => {
      // Find trigger node (entry point) — builder nodes name their kind in
      // `data.nodeType`, API-created ones in `type` (see nodeKind).
      const triggerNode = nodes.find(n => nodeKind(n) === 'trigger');
      if (!triggerNode) {
        await updateExecution(tx, execution.id, 'failed', null, 'No trigger node found');
        return;
      }

      // Execute starting from trigger
      walk.stack.push(triggerNode.id);
      first.end = await runSegment(tx, walk, false, walkGraph);
    });
    await runAfterCommit(walk, first.end, false, walkGraph);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    captureError(err, `workflow:${workflow.name}`);
    try {
      await updateExecution(db, execution.id, 'failed', null, message);
    } catch (updateErr) {
      captureError(updateErr, 'workflow:execution-status-update');
    }
  }

  return execution.id;
}

/**
 * Visit nodes depth-first, in the order the recursive walk used to, until the
 * stack is empty or an inline wait ends the segment. Returns that wait's delay
 * in ms, or 0 when the graph is done.
 */
async function walkGraph(dbOrTx: NodePgDatabase | typeof db, walk: WalkState): Promise<number> {
  for (let nodeId = walk.stack.pop(); nodeId !== undefined; nodeId = walk.stack.pop()) {
    const delayMs = await executeNode(dbOrTx, nodeId, walk);
    if (delayMs > 0) return delayMs;
  }
  return 0;
}

/**
 * Run one node and push the children to visit next. Returns the delay of an
 * inline wait (the caller ends the segment and sleeps outside it), else 0.
 */
async function executeNode(
  dbOrTx: NodePgDatabase | typeof db,
  nodeId: string,
  walk: WalkState,
): Promise<number> {
  const { nodes, children, executionId, tenantId, userId, ctx, visited, actionFailures, dryRun } = walk;
  // Cycle prevention + dedupe: visited nodes never re-run in one execution
  // (fan-in convergence fires once — no duplicate side-effects like double sends).
  if (visited.has(nodeId)) return 0;
  visited.add(nodeId);

  const node = nodes.find(n => n.id === nodeId);
  if (!node) return 0;

  const kind = nodeKind(node);
  const data = nodeData(node);

  // Log execution
  await dbOrTx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId,
    tenantId,
    message: `Executing node: ${kind} (${node.id})`,
    level: 'info',
    stepName: kind,
  });

  // The outcome a condition node selected, when its edges carry handles.
  let branchHandle: 'true' | 'false' | null = null;
  // An inline wait's delay, slept by the caller after this segment commits.
  let inlineDelayMs = 0;

  // Handle different node types
  switch (kind) {
    case 'trigger':
      // Trigger node is a no-op, just pass through
      break;

    case 'condition': {
      const { field, operator, value } = data as { field?: string; operator?: string; value?: unknown };
      if (!field) break;
      const fieldValue = getNestedValue(ctx, field);
      const conditionMet = evaluateCondition(fieldValue, operator || 'equals', value);
      // #4756: a condition whose edges carry true/false handles is an if/else,
      // so both outcomes continue (down their own edge). A condition with no
      // labelled edge is the old single-output shape: true proceeds, false stops.
      const hasLabelledOutputs = (children.get(nodeId) || []).some(
        (e) => e.handle === 'true' || e.handle === 'false',
      );
      if (hasLabelledOutputs) {
        branchHandle = conditionMet ? 'true' : 'false';
      } else if (!conditionMet) {
        return 0;
      }
      break;
    }

    case 'wait': {
      const { duration, unit, seconds } = data as { duration?: number; unit?: string; seconds?: number };
      // The builder's wait editor writes `config.seconds`; API-created nodes
      // write duration/unit. Read both or a builder wait is always zero.
      const { delayMs, effectiveDelayMs, capped } = waitDelayMs(
        duration ?? seconds,
        unit ?? (seconds !== undefined ? 'seconds' : undefined),
      );
      if (effectiveDelayMs > 0) {
        // #4755: a wait longer than the inline cap suspends the run instead of
        // silently shortening it; the resume cron continues from this node.
        const durable = !dryRun && delayMs > INLINE_WAIT_MAX_MS;
        const resumeAt = new Date(Date.now() + delayMs).toISOString();
        await dbOrTx.insert(workflowExecutionLogs).values({
          workflowExecutionId: executionId,
          tenantId,
          message: durable
            ? `Wait step: ${duration ?? seconds} ${unit ?? 'seconds'} exceeds the inline cap — suspended until ${resumeAt}`
            : capped
              ? `Wait step: ${duration ?? seconds} ${unit ?? 'seconds'} exceeds 60s cap — waiting 60s instead`
              : `Wait step: waiting ${effectiveDelayMs / 1000}s`,
          level: durable || capped ? 'warn' : 'info',
          stepName: 'wait',
        });
        if (durable) {
          throw new WorkflowSuspended({
            nodeId, resumeAt, userId, visited: [...visited], ctx, actionFailures,
          });
        }
        // Never sleep here: the caller commits the segment first.
        if (!dryRun) inlineDelayMs = effectiveDelayMs;
      }
      break;
    }

    case 'approval': {
      await executeApprovalNode({
        dbOrTx, data, executionId, tenantId, userId, ctx, nodeId, visited, actionFailures, dryRun,
      });
      break;
    }

    default: {
      // Action nodes: action_send_email, action_create_task, etc.
      if (kind.startsWith('action_')) {
        const actionType = kind.replace('action_', '');
        await executeActionNode(dbOrTx, actionType, data, executionId, tenantId, userId, ctx, actionFailures, dryRun, walk.outbox);
      } else {
        // Was skipped silently and the run still said "completed"; report it so the execution is marked failed.
        actionFailures.push(`node ${nodeId}: unknown type "${kind}"`);
      }
      break;
    }
  }

  // Proceed to children. On a branching condition, an edge labelled for the
  // other outcome is not taken; unlabelled edges stay the default path of
  // existing graphs. Pushed in reverse so the first child is visited first.
  const next = (children.get(nodeId) || [])
    .filter((edge) => !(branchHandle && edge.handle && edge.handle !== branchHandle))
    .map((edge) => edge.target);
  for (let i = next.length - 1; i >= 0; i--) walk.stack.push(next[i]!);
  return inlineDelayMs;
}

/** What happened when a suspended run was offered to the resume path. */
export type WaitResumeOutcome = 'resumed' | 'resuspended' | 'skipped' | 'failed';

/**
 * Continue a run suspended on a #4755 wait or a #4757 approval, if it is due.
 *
 * The execution row is locked with FOR UPDATE SKIP LOCKED for the whole resume
 * transaction: overlapping cron ticks cannot resume the same wait twice, and a
 * crash rolls everything back, leaving the wait pending for the next tick. The
 * run's external sends are delivered only after that transaction commits, so a
 * rolled-back resume sends nothing and the retry does not send twice. A crash
 * between the commit and a send leaves it in the outbox (#5304): the
 * resume-workflow-waits sweep sends it once and finishes the run.
 *
 * A time wait is due at its `resumeAt`; an approval wait is due when its
 * request is decided (approved continues, rejected fails the run with the
 * reason). Both are found by the same sweep, so a decision whose immediate
 * resume crashed is retried on the next tick instead of stranding the run.
 *
 * The saved context is JSON from the execution metadata, so Drizzle `Date`
 * values round-trip as ISO strings when the run resumes.
 */
export async function resumeWaitingWorkflow(
  executionId: string,
  now = new Date(),
): Promise<WaitResumeOutcome> {
  const resumed: { walk?: WalkState } = {};
  const outcome = await db.transaction(async (tx): Promise<WaitResumeOutcome | SegmentEnd> => {
    const [row] = await tx
      .select()
      .from(workflowExecutions)
      .where(and(
        eq(workflowExecutions.id, executionId),
        sql`${workflowExecutions.metadata}->'wait' IS NOT NULL`,
      ))
      .for('update', { skipLocked: true })
      .limit(1);
    if (!row) return 'skipped';

    const state = readWaitState(row.metadata);
    if (!state) return 'skipped';

    // #4757: an approval wait is due only once the request has been decided.
    // Reading the decision inside the locked transaction means the run can
    // neither continue on a pending request nor miss an approved one.
    let approval: ApprovalDecision | undefined;
    if (state.approvalRequestId) {
      approval = await readApprovalDecision(tx, state.approvalRequestId, row.tenantId);
      if (approval?.status === 'pending') return 'skipped';
    } else if (!state.resumeAt || new Date(state.resumeAt).getTime() > now.getTime()) {
      return 'skipped';
    }

    // Consume the wait inside the transaction: a rollback restores it, a
    // re-suspension below writes a fresh one. Terminal paths cannot leave the
    // row looking due forever.
    await tx.update(workflowExecutions)
      .set({ metadata: {} })
      .where(eq(workflowExecutions.id, row.id));

    // #4757: a rejected approval stops the run and says why, both in the run
    // log and on the execution row the runs page renders.
    if (state.approvalRequestId && approval?.status !== 'approved') {
      await failRejectedApproval(tx, row.id, row.tenantId, state.approvalRequestId, approval, state.ctx);
      return 'failed';
    }

    const [workflow] = await tx
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, row.workflowId), eq(workflows.tenantId, row.tenantId)))
      .limit(1);
    if (!workflow) {
      await updateExecution(tx, row.id, 'failed', null, 'Workflow not found while resuming a wait');
      return 'failed';
    }

    const children = buildChildren((workflow.edges as WorkflowEdge[]) || []);
    const walk: WalkState = {
      nodes: (workflow.nodes as WorkflowNode[]) || [],
      children,
      executionId: row.id,
      tenantId: row.tenantId,
      userId: state.userId,
      ctx: state.ctx,
      visited: new Set(state.visited),
      actionFailures: [...state.actionFailures],
      dryRun: false,
      // Continue from the suspended node's children, first child on top.
      stack: (children.get(state.nodeId) || []).map((edge) => edge.target).reverse(),
      outbox: [],
      delayMs: 0,
    };
    resumed.walk = walk;
    return runSegment(tx, walk, true, walkGraph);
  });

  if (!resumed.walk || outcome === 'skipped' || outcome === 'resumed' || outcome === 'resuspended') {
    return outcome as WaitResumeOutcome;
  }
  // The locked transaction has committed: deliver its sends, then run any
  // segments after inline waits.
  const end = await runAfterCommit(resumed.walk, outcome, true, walkGraph);
  if (end === 'suspended') return 'resuspended';
  if (end === 'failed') return 'failed';
  return 'resumed';
}

export interface WaitResumeSweep {
  resumed: number;
  resuspended: number;
  skipped: number;
  failed: number;
  tenantsVisited: number;
  tenantsSkipped: number;
  tenantsFailed: number;
}

/**
 * Resume every due #4755 wait, one tenant at a time under its own RLS context.
 *
 * The read is scoped like the rest of the cron sweeps: `workflow_executions` is
 * FORCE-RLS, so an unscoped read would report a clean sweep over zero work.
 */
export async function resumeDueWorkflowWaits(now = new Date()): Promise<WaitResumeSweep> {
  const result: WaitResumeSweep = {
    resumed: 0, resuspended: 0, skipped: 0, failed: 0,
    tenantsVisited: 0, tenantsSkipped: 0, tenantsFailed: 0,
  };

  const sweep = await sweepTenants('cron/resume-workflow-waits', async () => {
    const due = await db
      .select({ id: workflowExecutions.id })
      .from(workflowExecutions)
      .where(and(
        sql`${workflowExecutions.metadata}->'wait' IS NOT NULL`,
        sql`${workflowExecutions.metadata}->'wait'->>'resumeAt' <= ${now.toISOString()}`,
      ))
      .limit(500);
    for (const { id } of due) {
      result[await resumeWaitingWorkflow(id, now)]++;
    }
  });

  result.tenantsVisited = sweep.visited;
  result.tenantsSkipped = sweep.skipped.length;
  result.tenantsFailed = sweep.failed.length;
  return result;
}

/** Adjacency map for the graph walk: source node id → outgoing edges. */
function buildChildren(edges: WorkflowEdge[]): Map<string, { target: string; handle?: string }[]> {
  const children = new Map<string, { target: string; handle?: string }[]>();
  for (const edge of edges) {
    const list = children.get(edge.source) || [];
    list.push({ target: edge.target, handle: edge.sourceHandle });
    children.set(edge.source, list);
  }
  return children;
}
