/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Node-shape normalisation for the workflow engine (#4752).
 *
 * Two shapes share the `workflows.nodes` JSONB column:
 *  - API-created nodes: the kind is `type` (`trigger`, `action_send_email`)
 *    and the action fields are flat in `data`;
 *  - builder-saved ReactFlow nodes: `type: 'workflowNode'`, the kind is
 *    `data.nodeType`, and the editable fields live under `data.config`.
 *
 * The executor has to read both, or every UI-built workflow dies with
 * "No trigger node found" and its action config never reaches the actions.
 */

export interface WorkflowNodeShape {
  id: string;
  type: string;
  data?: Record<string, unknown>;
}

/** The node kind the executor switches on. */
export function nodeKind(node: WorkflowNodeShape): string {
  if (node.type !== 'workflowNode') return node.type;
  const kind = node.data?.['nodeType'];
  return typeof kind === 'string' && kind.length > 0 ? kind : node.type;
}

/**
 * A node's action configuration, flattened. `data.config` is merged underneath
 * the flat fields, so a builder field reaches the action branches under the
 * same key an API-created node uses, and a flat field still wins.
 */
export function nodeData(node: WorkflowNodeShape): Record<string, unknown> {
  const config = node.data?.['config'];
  if (config && typeof config === 'object' && !Array.isArray(config)) {
    return { ...(config as Record<string, unknown>), ...node.data };
  }
  return node.data ?? {};
}
