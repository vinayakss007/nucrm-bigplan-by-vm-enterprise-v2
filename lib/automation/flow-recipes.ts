/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Prebuilt flow recipes for the visual workflow engine (#4625).
 *
 * A recipe is a ready-made draft workflow: trigger + a linear chain of the node
 * kinds `lib/automation/workflow-executor.ts` already understands (`trigger`,
 * `action_*`, `condition`, `wait`). It is NOT a new engine and adds no action
 * types: installing a recipe is the same `POST /api/tenant/workflows` a canvas
 * save uses, only with the graph supplied from here.
 *
 * Nodes use the builder (ReactFlow) shape the executor normalises in
 * `workflow-node-shape.ts`: `type: 'workflowNode'`, the kind in
 * `data.nodeType`, the action fields in `data.config`. That means a recipe
 * opened in the builder renders as a normal canvas, and a recipe installed over
 * the API is still walked by the executor.
 *
 * Steps a recipe would need but the engine does not have yet (a
 * `message.received` trigger, sequence enroll/pause, deal-stage update,
 * due-date on create_task) are deliberately absent rather than faked; see
 * `docs/AUTOMATION-FLOW-RECIPES.md`.
 */

import type { WorkflowTriggerType } from './workflow-trigger';

export interface FlowRecipeNode {
  id: string;
  type: 'workflowNode';
  position: { x: number; y: number };
  data: {
    label: string;
    nodeType: string;
    description?: string;
    config: Record<string, unknown>;
  };
}

export interface FlowRecipeEdge {
  id: string;
  source: string;
  target: string;
  animated?: boolean;
}

export type FlowRecipeStage = 'capture' | 'warm' | 'engage' | 'book' | 'track' | 'support';

export interface FlowRecipe {
  id: string;
  name: string;
  description: string;
  stage: FlowRecipeStage;
  /** Module ids the recipe's steps depend on (`lib/modules/registry.ts`). */
  requiredModules: readonly string[];
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  nodes: FlowRecipeNode[];
  edges: FlowRecipeEdge[];
}

interface StepSpec {
  id: string;
  nodeType: string;
  label: string;
  description?: string;
  config?: Record<string, unknown>;
}

const X = 400;
const Y_GAP = 160;

/** Lay a trigger + steps out as a vertical, fully connected chain. */
function chain(steps: StepSpec[]): Pick<FlowRecipe, 'nodes' | 'edges'> {
  const nodes: FlowRecipeNode[] = steps.map((step, index) => ({
    id: step.id,
    type: 'workflowNode',
    position: { x: X, y: 50 + index * Y_GAP },
    data: {
      label: step.label,
      nodeType: step.nodeType,
      ...(step.description ? { description: step.description } : {}),
      config: step.config ?? {},
    },
  }));
  const edges: FlowRecipeEdge[] = nodes.slice(0, -1).map((node, index) => ({
    id: `e-${node.id}-${nodes[index + 1]!.id}`,
    source: node.id,
    target: nodes[index + 1]!.id,
    animated: true,
  }));
  return { nodes, edges };
}

/** Every recipe starts with the same trigger node; only its caption differs. */
function trigger(description: string): StepSpec {
  return { id: 'trigger-1', nodeType: 'trigger', label: 'Trigger', description, config: {} };
}

export const FLOW_RECIPES: readonly FlowRecipe[] = [
  {
    id: 'capture-form-lead',
    name: 'Capture → work a form lead',
    description:
      'When a form is submitted: tag the contact, send an acknowledgement, open a first-response task and notify the owner.',
    stage: 'capture',
    requiredModules: ['core-crm', 'automation-basic', 'forms-builder'],
    triggerType: 'event',
    triggerConfig: { entity: 'form', event: 'submitted' },
    ...chain([
      trigger('Form Submitted'),
      { id: 'tag-inbound', nodeType: 'action_add_tag', label: 'Tag inbound', config: { tag: 'inbound' } },
      {
        id: 'email-ack',
        nodeType: 'action_send_email',
        label: 'Send acknowledgement',
        config: {
          subject: 'Thanks for reaching out, {{first_name}}',
          body: '<p>Hi {{first_name}},</p><p>Thanks for contacting us. A teammate will get back to you shortly.</p>',
        },
      },
      {
        id: 'task-first-response',
        nodeType: 'action_create_task',
        label: 'First response task',
        config: { title: 'First response to {{first_name}}', priority: 'high' },
      },
      {
        id: 'notify-owner',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: {
          title: 'New form submission',
          body: '{{first_name}} {{last_name}} ({{email}}) submitted a form.',
          link: '/tenant/contacts',
        },
      },
    ]),
  },
  {
    id: 'warm-lead-welcome',
    name: 'Warm → welcome and check in',
    description:
      'When a lead is created: tag it for nurture, send the welcome email, wait two days, then open a check-in task and notify the owner.',
    stage: 'warm',
    requiredModules: ['core-crm', 'automation-basic'],
    triggerType: 'event',
    triggerConfig: { entity: 'lead', event: 'created' },
    ...chain([
      trigger('Lead Created'),
      { id: 'tag-nurture', nodeType: 'action_add_tag', label: 'Tag nurture', config: { tag: 'nurture' } },
      {
        id: 'email-welcome',
        nodeType: 'action_send_email',
        label: 'Send welcome email',
        config: {
          subject: 'Welcome, {{first_name}}',
          body: '<p>Hi {{first_name}},</p><p>Thanks for your interest. Here is what we can do for you…</p>',
        },
      },
      { id: 'wait-2d', nodeType: 'wait', label: 'Wait 2 days', config: { duration: 2, unit: 'days' } },
      {
        id: 'task-check-in',
        nodeType: 'action_create_task',
        label: 'Check-in task',
        config: { title: 'Check in with {{first_name}}', priority: 'medium' },
      },
      {
        id: 'notify-check-in',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'Nurture check-in due', body: 'The two-day welcome wait for {{first_name}} is over.' },
      },
    ]),
  },
  {
    id: 'engage-reply-triage',
    name: 'Engage → triage an engaged contact',
    description:
      'When a contact is updated and its lifecycle stage is engaged: open a reply task and notify the owner. Stops quietly for any other stage.',
    stage: 'engage',
    requiredModules: ['core-crm', 'automation-basic'],
    triggerType: 'event',
    triggerConfig: { entity: 'contact', event: 'updated' },
    ...chain([
      trigger('Contact Updated'),
      {
        id: 'condition-engaged',
        nodeType: 'condition',
        label: 'Lifecycle is engaged',
        config: { field: 'contact.lifecycleStage', operator: 'equals', value: 'engaged' },
      },
      {
        id: 'task-reply',
        nodeType: 'action_create_task',
        label: 'Reply task',
        config: { title: 'Reply to {{first_name}}', priority: 'high' },
      },
      {
        id: 'notify-reply',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'Engaged contact needs a reply', body: '{{first_name}} {{last_name}} moved to engaged.' },
      },
    ]),
  },
  {
    id: 'book-meeting-prep',
    name: 'Book → confirm and prep a meeting',
    description:
      'When a meeting is booked: move the contact to meeting_booked, send the confirmation, open a prep task and notify the owner.',
    stage: 'book',
    requiredModules: ['core-crm', 'automation-basic'],
    triggerType: 'event',
    triggerConfig: { entity: 'meeting', event: 'created' },
    ...chain([
      trigger('Meeting Created'),
      {
        id: 'update-lifecycle',
        nodeType: 'action_update_contact',
        label: 'Mark meeting booked',
        config: { field: 'lifecycleStage', value: 'meeting_booked' },
      },
      {
        id: 'email-confirm',
        nodeType: 'action_send_email',
        label: 'Send confirmation',
        config: {
          subject: 'Your meeting is booked',
          body: '<p>Hi {{first_name}},</p><p>Your meeting is confirmed. We will send an agenda before we meet.</p>',
        },
      },
      {
        id: 'task-prep',
        nodeType: 'action_create_task',
        label: 'Meeting prep task',
        config: { title: 'Prep agenda for {{first_name}}', priority: 'high' },
      },
      {
        id: 'notify-meeting',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'Meeting booked', body: 'A meeting with {{first_name}} was just created.' },
      },
    ]),
  },
  {
    id: 'track-deal-won',
    name: 'Track → onboard a won deal',
    description:
      'When a deal is won: open an onboarding task, notify the owner, and raise a second alert when the amount is above 1000.',
    stage: 'track',
    requiredModules: ['core-crm', 'automation-basic'],
    triggerType: 'event',
    triggerConfig: { entity: 'deal', event: 'won' },
    ...chain([
      trigger('Deal Won'),
      {
        id: 'task-onboarding',
        nodeType: 'action_create_task',
        label: 'Onboarding task',
        config: { title: 'Kick off onboarding for {{deal_title}}', priority: 'high' },
      },
      {
        id: 'notify-won',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'Deal won', body: '{{deal_title}} closed at {{deal_value}}.' },
      },
      {
        id: 'condition-high-value',
        nodeType: 'condition',
        label: 'Amount above 1000',
        config: { field: 'amount', operator: 'greater_than', value: 1000 },
      },
      {
        id: 'notify-high-value',
        nodeType: 'action_send_notification',
        label: 'High-value alert',
        config: { title: 'High-value deal won', body: '{{deal_title}} is worth a closer look at onboarding.' },
      },
    ]),
  },
  {
    id: 'support-ticket-ack',
    name: 'Support → triage a new ticket',
    description: 'When a ticket is created: open a triage task and notify the owner.',
    stage: 'support',
    requiredModules: ['core-crm', 'automation-basic', 'service-helpdesk'],
    triggerType: 'event',
    triggerConfig: { entity: 'ticket', event: 'created' },
    ...chain([
      trigger('Ticket Created'),
      {
        id: 'task-triage',
        nodeType: 'action_create_task',
        label: 'Triage task',
        config: { title: 'Triage new support ticket', priority: 'high' },
      },
      {
        id: 'notify-ticket',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'New support ticket', body: 'A new ticket needs triage.', link: '/tenant/tickets' },
      },
    ]),
  },
  {
    id: 'daily-followup-sweep',
    name: 'Nudge → daily follow-up sweep',
    description:
      'Every day at 09:00 UTC: open a follow-up review task for the workflow owner and notify them.',
    stage: 'engage',
    requiredModules: ['core-crm', 'automation-basic'],
    triggerType: 'schedule',
    triggerConfig: { cron: '0 9 * * *' },
    ...chain([
      trigger('Scheduled'),
      {
        id: 'task-sweep',
        nodeType: 'action_create_task',
        label: 'Follow-up review task',
        config: { title: 'Review stalled follow-ups', priority: 'medium' },
      },
      {
        id: 'notify-sweep',
        nodeType: 'action_send_notification',
        label: 'Notify owner',
        config: { title: 'Daily follow-up sweep', body: 'Review today’s stalled follow-ups.' },
      },
    ]),
  },
];

export function getFlowRecipe(id: string): FlowRecipe | undefined {
  return FLOW_RECIPES.find((recipe) => recipe.id === id);
}

export interface FlowRecipeWorkflowInput {
  name: string;
  description: string;
  trigger_type: WorkflowTriggerType;
  trigger_config: Record<string, unknown>;
  nodes: FlowRecipeNode[];
  edges: FlowRecipeEdge[];
}

/**
 * The `POST /api/tenant/workflows` body a recipe installs. Fresh copies, so a
 * caller mutating the payload (the route merges the request over it) can never
 * edit the shipped catalog.
 */
export function flowRecipeWorkflowInput(recipe: FlowRecipe): FlowRecipeWorkflowInput {
  return {
    name: recipe.name,
    description: recipe.description,
    trigger_type: recipe.triggerType,
    trigger_config: { ...recipe.triggerConfig },
    nodes: recipe.nodes.map((node) => ({
      ...node,
      position: { ...node.position },
      data: { ...node.data, config: { ...node.data.config } },
    })),
    edges: recipe.edges.map((edge) => ({ ...edge })),
  };
}

/**
 * `workflow_actions` rows for a recipe, derived exactly the way the builder
 * derives them on save (`components/tenant/workflow-builder.tsx`): one row per
 * non-trigger node, in canvas order.
 */
export function flowRecipeActionRows(recipe: FlowRecipe): Array<{
  action_type: string;
  action_config: Record<string, unknown>;
  condition_config: Record<string, unknown>;
}> {
  return recipe.nodes
    .filter((node) => node.data.nodeType !== 'trigger')
    .map((node) => ({
      action_type: node.data.nodeType.replace(/^action_/, ''),
      action_config: { ...node.data.config },
      condition_config: {},
    }));
}
