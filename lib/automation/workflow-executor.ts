/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Workflow Execution Engine
 *
 * Executes workflows created via the visual builder (ReactFlow nodes/edges).
 * Walks the node graph, executes actions in topological order, handles
 * conditions, and updates execution status.
 */

import { db } from '@/drizzle/db';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  workflows,
  workflowExecutions,
  workflowActionLogs,
  workflowExecutionLogs,
  contacts,
  deals,
  tasks,
  callLogs,
  tenants,
} from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import {
  evaluateCondition,
  getNestedValue,
  interpolate,
  interpolateHtml,
} from './workflow-values';
import { createNotification } from '@/lib/notifications';
import { captureError } from '@/lib/capture-error';
import { safeFetch } from '@/lib/security/ssrf';
import { normalizeWorkflowNodes, normalizeWorkflowEdges } from '@/lib/automation/workflow-graph';
import { addJob } from '@/lib/queue';

interface WorkflowNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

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
  /** Dry run: evaluate the graph and log intended steps without side effects. */
  test?: boolean;
}

/**
 * Execute a workflow by ID, walking its node graph and running actions.
 * All mutations are wrapped in a single transaction for atomicity.
 */
export async function executeWorkflow(options: ExecuteWorkflowOptions): Promise<string> {
  const { tenantId, userId, workflowId, contactId, dealId, inputData = {}, test = false } = options;
  const dryRun = test || inputData.test === true;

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
  const ctx: Record<string, unknown> = { ...inputData, contact_id: contactId, deal_id: dealId, tenant_id: tenantId, user_id: userId };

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

  // Parse nodes and edges from workflow, then normalise the builder's saved
  // shape ({type:'workflowNode', data:{nodeType, config}}) onto the vocabulary
  // this executor speaks. Executor-shaped graphs pass through unchanged.
  const nodes = normalizeWorkflowNodes((workflow.nodes as WorkflowNode[]) || []) as WorkflowNode[];
  const edges = normalizeWorkflowEdges(
    nodes,
    (workflow.edges as WorkflowEdge[]) || [],
  ) as WorkflowEdge[];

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

  try {
    // Actions that fail are caught inside executeActionNode so one bad node
    // cannot roll back the nodes behind it. The outcomes still have to reach
    // the status below, so the walk collects them (#3139).
    const actionFailures: string[] = [];

    // Wrap node execution + status update in a transaction for atomicity
    // A parked wait unwinds the walk with a sentinel; the holder lets TS see
    // the value assigned inside the transaction callback.
    const suspension: { value: { nodeId: string; resumeAt: Date } | null } = { value: null };
    await db.transaction(async (tx) => {
      // Find trigger node (entry point)
      const triggerNode = nodes.find(n => n.type === 'trigger');
      if (!triggerNode) {
        await updateExecution(tx, execution.id, 'failed', null, 'No trigger node found');
        return;
      }

      // Execute starting from trigger
      try {
        await executeNode(tx, triggerNode.id, nodes, children, execution.id, tenantId, userId, ctx, new Set(), actionFailures, dryRun);
      } catch (err) {
        if (err instanceof WorkflowSuspended) {
          suspension.value = { nodeId: err.nodeId, resumeAt: err.resumeAt };
          return; // keep the execution 'running'; the resume job finishes it
        }
        throw err;
      }

      // A run whose actions were all rejected by the provider, or that threw on
      // every node, used to be written as 'completed' — indistinguishable from a
      // run that did everything. 'failed' is already allowed by
      // chk_workflow_executions_status, so no migration is needed to report it.
      if (actionFailures.length > 0) {
        await updateExecution(
          tx,
          execution.id,
          'failed',
          ctx,
          `${actionFailures.length} action(s) failed: ${actionFailures.join('; ')}`.slice(0, 500),
        );
      } else {
        await updateExecution(tx, execution.id, 'completed', ctx);
      }
    });

    const parked = suspension.value as { nodeId: string; resumeAt: Date } | null;
    if (parked) {
      try {
        await addJob(
          'resume-workflow',
          { tenantId, executionId: execution.id, userId },
          { delay: Math.max(0, parked.resumeAt.getTime() - Date.now()), attempts: 5 },
        );
      } catch (queueErr) {
        const message = queueErr instanceof Error ? queueErr.message : String(queueErr);
        captureError(queueErr, 'workflow:resume-enqueue');
        // Do not leave a 'running' execution nobody will ever pick up.
        await updateExecution(db, execution.id, 'failed', null, `Could not schedule the delayed resume: ${message}`.slice(0, 500));
      }
    }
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

async function executeNode(
  dbOrTx: NodePgDatabase | typeof db,
  nodeId: string,
  nodes: WorkflowNode[],
  children: Map<string, { target: string; handle?: string }[]>,
  executionId: string,
  tenantId: string,
  userId: string | undefined,
  ctx: Record<string, unknown>,
  visited: Set<string>,
  actionFailures: string[],
  dryRun: boolean
): Promise<void> {
  // Cycle detection: skip nodes already visited in this execution path.
  // NOTE: The visited Set serves as both cycle prevention AND deduplication.
  // In DAG workflows with fan-in (multiple branches converging on the same node),
  // a shared node will only execute once per workflow run -- whichever branch
  // reaches it first. This is intentional: each workflow execution produces
  // exactly one invocation per node, avoiding duplicate side-effects (e.g.,
  // sending the same email twice). If per-path execution is needed in the future,
  // use a recursion-stack approach instead of a global visited set.
  if (visited.has(nodeId)) return;
  visited.add(nodeId);

  const node = nodes.find(n => n.id === nodeId);
  if (!node) return;

  // Log execution
  await dbOrTx.insert(workflowExecutionLogs).values({
    workflowExecutionId: executionId,
    tenantId,
    message: `Executing node: ${node.type} (${node.id})`,
    level: 'info',
    stepName: node.type,
  });

  // Handle different node types
  // A condition routes its children by edge handle; null means "not a condition".
  let conditionBranch: boolean | null = null;
  switch (node.type) {
    case 'trigger':
      // Trigger node is a no-op, just pass through
      break;

    case 'condition': {
      const { field, operator, value } = node.data as { field?: string; operator?: string; value?: unknown };
      if (!field) break;
      const fieldValue = getNestedValue(ctx, field);
      // Both paths run now: the edge's sourceHandle ("true"/"false") decides
      // which children execute below. Legacy graphs have one unlabelled handle
      // and keep the old behaviour (it means the true path).
      conditionBranch = evaluateCondition(fieldValue, operator || 'equals', value);
      break;
    }

    case 'wait': {
      const { duration, unit } = node.data as { duration?: number; unit?: string };
      // Convert duration to milliseconds based on the unit
      let delayMs = 0;
      if (typeof duration === 'number' && duration > 0) {
        switch ((unit || 'minutes').toLowerCase()) {
          case 'seconds': delayMs = duration * 1000; break;
          case 'hours': delayMs = duration * 3_600_000; break;
          case 'days': delayMs = duration * 86_400_000; break;
          default: delayMs = duration * 60_000; break;
        }
      }
      // Short waits run inline; anything longer is parked and resumed from the
      // queue. Sleeping inside the execution transaction held a DB connection
      // (and the row locks) for the whole wait, and 60s was the hard ceiling.
      const MAX_INLINE_WAIT_MS = 60_000;
      if (!dryRun && delayMs > MAX_INLINE_WAIT_MS) {
        const resumeAt = new Date(Date.now() + delayMs);
        const waitState = {
          nodeId: node.id,
          resumeAt: resumeAt.toISOString(),
          userId: userId ?? null,
          ctx,
          visited: [...visited],
        };
        await dbOrTx.update(workflowExecutions)
          .set({
            metadata: sql`jsonb_set(COALESCE(${workflowExecutions.metadata}, '{}'::jsonb), '{wait}', ${JSON.stringify(waitState)}::jsonb)`,
          })
          .where(eq(workflowExecutions.id, executionId));
        await dbOrTx.insert(workflowExecutionLogs).values({
          workflowExecutionId: executionId,
          tenantId,
          message: `Wait step: pausing until ${resumeAt.toISOString()} (resumes automatically)`,
          level: 'info',
          stepName: 'wait',
        });
        throw new WorkflowSuspended(node.id, resumeAt);
      }
      const capped = delayMs > MAX_INLINE_WAIT_MS;
      const effectiveDelayMs = Math.min(delayMs, MAX_INLINE_WAIT_MS);
      if (effectiveDelayMs > 0) {
        await dbOrTx.insert(workflowExecutionLogs).values({
          workflowExecutionId: executionId,
          tenantId,
          message: dryRun
            ? `[test] Would wait ${capped ? '60s (capped)' : `${effectiveDelayMs / 1000}s`}`
            : capped
              ? `Wait step: ${duration} ${unit} exceeds 60s cap — waiting 60s instead`
              : `Wait step: waiting ${effectiveDelayMs / 1000}s`,
          level: capped ? 'warn' : 'info',
          stepName: 'wait',
        });
        if (!dryRun) await new Promise(r => setTimeout(r, effectiveDelayMs));
      }
      break;
    }

    default: {
      // Action nodes: action_send_email, action_create_task, etc.
      if (node.type.startsWith('action_')) {
        const actionType = node.type.replace('action_', '');
        await executeActionNode(dbOrTx, actionType, node.data, executionId, tenantId, userId, ctx, actionFailures, dryRun);
      }
      break;
    }
  }

  // Proceed to children
  const childEdges = children.get(nodeId) || [];
  for (const edge of childEdges) {
    if (conditionBranch !== null) {
      const wanted = conditionBranch ? 'true' : 'false';
      if ((edge.handle ?? 'true') !== wanted) continue;
    }
    await executeNode(dbOrTx, edge.target, nodes, children, executionId, tenantId, userId, ctx, visited, actionFailures, dryRun);
  }
}

async function executeActionNode(
  dbOrTx: NodePgDatabase | typeof db,
  actionType: string,
  data: Record<string, unknown>,
  executionId: string,
  tenantId: string,
  userId: string | undefined,
  ctx: Record<string, unknown>,
  actionFailures: string[],
  dryRun: boolean
): Promise<void> {
  const actionLog = {
    executionId,
    tenantId,
    actionId: null as string | null,
    status: 'running' as string,
    startedAt: new Date(),
  };

  try {
    if (dryRun) {
      // Test runs must be safe: log what WOULD happen and never call the email
      // provider, the webhook URL or the database writers.
      actionLog.status = 'skipped';
      await dbOrTx.insert(workflowExecutionLogs).values({
        workflowExecutionId: executionId,
        tenantId,
        message: `[test] Would run ${actionType} with ${JSON.stringify(data)}`,
        level: 'info',
        stepName: actionType,
      });
      return;
    }
    switch (actionType) {
      case 'send_email': {
        const to = (data.to as string) || (ctx.email as string);
        if (!to) throw new Error('No email recipient');
        // #3131: a provider 4xx/5xx resolves `{ success: false, error }` instead
        // of throwing (#2422/#3045), so this has to be read or the action log
        // claims a delivery that never happened. This catch is below: the action
        // fails and the walk continues, like the no-recipient case above.
        const sent = await sendEmail({
          to,
          subject: interpolate((data.subject as string) || 'Message from NuCRM', ctx),
          html: interpolateHtml((data.body as string) || '', ctx),
        });
        if (!sent.success) throw new Error(sent.error ?? 'email provider rejected the automated send');
        break;
      }

      case 'create_task': {
        const contactId = ctx.contact_id as string;
        await dbOrTx.insert(tasks).values({
          tenantId,
          title: interpolate((data.title as string) || 'Follow up', ctx),
          priority: (data.priority as string) || 'medium',
          contactId: contactId || null,
          dealId: (ctx.deal_id as string) || null,
          assignedTo: (data.assigned_to as string) || (ctx.user_id as string) || null,
          createdBy: userId || null,
          completed: false,
        });
        break;
      }

      case 'update_contact': {
        const contactId = ctx.contact_id as string;
        if (!contactId) break;
        // Same allowlist as the rules engine (lib/automation/engine.ts): a
        // workflow must not be able to clear doNotContact/unsubscribed or
        // rewrite an owner by naming the column. Both spellings are accepted
        // and written as the Drizzle property name.
        const allowedFields: Record<string, string> = {
          lead_status: 'leadStatus', leadStatus: 'leadStatus',
          lifecycle_stage: 'lifecycleStage', lifecycleStage: 'lifecycleStage',
          assigned_to: 'assignedTo', assignedTo: 'assignedTo',
          score: 'score', tags: 'tags',
        };
        const updates: Record<string, unknown> = { updatedAt: new Date() };
        if (typeof data.field !== 'string' || !data.field) break;
        const column = allowedFields[data.field];
        if (!column) {
          throw new Error(`Field "${data.field}" is not updatable by a workflow`);
        }
        updates[column] = data.value;
        await dbOrTx.update(contacts).set(updates)
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
        break;
      }

      case 'add_tag': {
        const contactId = ctx.contact_id as string;
        const tag = data.tag as string;
        if (!contactId || !tag) break;
        const [existing] = await dbOrTx.select({ tags: contacts.tags })
          .from(contacts)
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId), isNull(contacts.deletedAt)))
          .limit(1);
        const currentTags = existing?.tags || [];
        if (!currentTags.includes(tag)) {
          await dbOrTx.update(contacts).set({ tags: [...currentTags, tag], updatedAt: new Date() })
            .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
        }
        break;
      }

      case 'send_notification': {
        const targetUserId = (data.user_id as string) || (ctx.user_id as string);
        if (!targetUserId) break;
        const stored = await createNotification({
          userId: targetUserId,
          tenantId,
          type: 'system',
          title: interpolate((data.title as string) || 'Workflow notification', ctx),
          body: data.body ? interpolate(data.body as string, ctx) : undefined,
          link: (data.link as string) || undefined,
        });
        if (!stored) throw new Error('notification was not persisted');
        break;
      }

      case 'fire_webhook': {
        const url = data.url as string;
        if (!url) break;
        const res = await safeFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'workflow.action',
            timestamp: new Date().toISOString(),
            tenant_id: tenantId,
            data: ctx,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);
        break;
      }

      case 'create_deal': {
        const stageId = data.stage_id as string;
        if (!stageId) throw new Error('stage_id required for create_deal');
        await dbOrTx.insert(deals).values({
          tenantId,
          title: interpolate((data.title as string) || 'New Deal', ctx),
          amount: (data.amount as string) || '0',
          pipelineId: (data.pipeline_id as string) || null,
          stageId,
          contactId: (ctx.contact_id as string) || null,
          companyId: (ctx.company_id as string) || null,
          assignedTo: (data.assigned_to as string) || (ctx.user_id as string) || null,
          createdBy: userId || null,
        });
        // #3409: count the deal this action just made — same reason as the
        // automation engine's identical branch, and the same counter.
        await dbOrTx.update(tenants)
          .set({ currentDeals: sql`COALESCE(${tenants.currentDeals}, 0) + 1` })
          .where(eq(tenants.id, tenantId));
        break;
      }

      case 'assign_contact': {
        const contactId = ctx.contact_id as string;
        const assignTo = (data.assigned_to as string) || (ctx.assigned_to as string);
        if (!contactId || !assignTo) break;
        await dbOrTx.update(contacts).set({ assignedTo: assignTo, updatedAt: new Date() })
          .where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
        break;
      }

      case 'log_call': {
        const contactId = ctx.contact_id as string;
        if (!contactId) break;
        await dbOrTx.insert(callLogs).values({
          tenantId,
          contactId,
          userId: userId || null,
          direction: (data.direction as string) || 'outbound',
          duration: (data.duration as number) || 0,
          notes: interpolate((data.notes as string) || 'Call logged by workflow', ctx),
          phoneNumber: (data.phone_number as string) || (ctx.phone as string) || null,
        });
        break;
      }

      default:
        throw new Error(`Unknown workflow action type: ${actionType}`);
    }

    actionLog.status = 'success';
  } catch (err: unknown) {
    actionLog.status = 'failed';
    const message = err instanceof Error ? err.message : String(err);
    // Recorded before the log write so a failing insert cannot erase the fact
    // that this action did not happen.
    actionFailures.push(`${actionType}: ${message}`);
    await dbOrTx.insert(workflowExecutionLogs).values({
      workflowExecutionId: executionId,
      tenantId,
      message: `Action ${actionType} failed: ${message}`,
      level: 'info',
      stepName: actionType,
    });
  } finally {
    await dbOrTx.insert(workflowActionLogs).values({
      ...actionLog,
      completedAt: new Date(),
      result: { actionType, data },
    });
  }
}

async function updateExecution(
  dbOrTx: NodePgDatabase | typeof db,
  executionId: string,
  status: string,
  outputData: Record<string, unknown> | null,
  errorMessage?: string
): Promise<void> {
  await dbOrTx
    .update(workflowExecutions)
    .set({
      status,
      outputData: outputData || undefined,
      errorMessage: errorMessage || null,
      completedAt: new Date(),
    })
    .where(eq(workflowExecutions.id, executionId));
}

/** Thrown inside the execution transaction when a wait parks the run. */
class WorkflowSuspended extends Error {
  constructor(readonly nodeId: string, readonly resumeAt: Date) {
    super(`Workflow suspended until ${resumeAt.toISOString()}`);
    this.name = 'WorkflowSuspended';
  }
}

function buildChildren(edges: WorkflowEdge[]): Map<string, { target: string; handle?: string }[]> {
  const children = new Map<string, { target: string; handle?: string }[]>();
  for (const edge of edges) {
    const list = children.get(edge.source) || [];
    list.push({ target: edge.target, handle: edge.sourceHandle });
    children.set(edge.source, list);
  }
  return children;
}

/**
 * Continue an execution parked by a long wait. The wait node stored the rest
 * of the walk (context, visited set, user) in workflow_executions.metadata.wait
 * and a delayed `resume-workflow` job calls this. Finishes the run with the same
 * completed/failed rules as a fresh execution.
 */
export async function resumeWorkflow(options: {
  tenantId: string;
  executionId: string;
  userId?: string;
}): Promise<string> {
  const { tenantId, executionId, userId } = options;

  const [execution] = await db
    .select()
    .from(workflowExecutions)
    .where(and(eq(workflowExecutions.id, executionId), eq(workflowExecutions.tenantId, tenantId)))
    .limit(1);
  if (!execution) throw new Error('Workflow execution not found');
  if (execution.status !== 'running') return execution.id;

  const metadata = (execution.metadata ?? {}) as {
    wait?: {
      nodeId?: string;
      resumeAt?: string;
      userId?: string | null;
      ctx?: Record<string, unknown>;
      visited?: string[];
    };
  };
  const wait = metadata.wait;
  // Nothing parked (a duplicate job after a resume): nothing to do.
  if (!wait?.nodeId) return execution.id;

  const resumeAt = wait.resumeAt ? new Date(wait.resumeAt).getTime() : 0;
  if (resumeAt > Date.now()) {
    // Early or duplicate delivery: put the remainder back on the queue.
    await addJob(
      'resume-workflow',
      { tenantId, executionId, userId: wait.userId ?? userId },
      { delay: resumeAt - Date.now(), attempts: 5 },
    );
    return execution.id;
  }

  const [workflow] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, execution.workflowId), eq(workflows.tenantId, tenantId)))
    .limit(1);
  if (!workflow) throw new Error('Workflow not found');

  const nodes = normalizeWorkflowNodes((workflow.nodes as WorkflowNode[]) || []) as WorkflowNode[];
  const edges = normalizeWorkflowEdges(
    nodes,
    (workflow.edges as WorkflowEdge[]) || [],
  ) as WorkflowEdge[];
  const children = buildChildren(edges);

  if (!nodes.some((n) => n.id === wait.nodeId)) {
    throw new Error('The paused step no longer exists in this workflow');
  }

  const ctx = wait.ctx ?? ((execution.inputData as Record<string, unknown> | null) ?? {});
  const visited = new Set<string>(wait.visited ?? [wait.nodeId]);
  const actionFailures: string[] = [];
  const actorId = wait.userId ?? userId;

  await db.transaction(async (tx) => {
    for (const edge of children.get(wait.nodeId!) ?? []) {
      await executeNode(tx, edge.target, nodes, children, execution.id, tenantId, actorId, ctx, visited, actionFailures, false);
    }

    // Drop the parked state now that it has been consumed.
    await tx.update(workflowExecutions)
      .set({ metadata: sql`COALESCE(${workflowExecutions.metadata}, '{}'::jsonb) - 'wait'` })
      .where(and(eq(workflowExecutions.id, execution.id), eq(workflowExecutions.tenantId, tenantId)));

    if (actionFailures.length > 0) {
      await updateExecution(
        tx,
        execution.id,
        'failed',
        ctx,
        `${actionFailures.length} action(s) failed: ${actionFailures.join('; ')}`.slice(0, 500),
      );
    } else {
      await updateExecution(tx, execution.id, 'completed', ctx);
    }
  });

  return execution.id;
}
