/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Normalisation between the workflow BUILDER's saved graph and the EXECUTOR.
 *
 * The builder is a ReactFlow canvas: every step is one node component with
 * `type: 'workflowNode'` and the real step in `data.nodeType` (a NODE_PALETTE
 * key such as `trigger`, `wait`, `action_send_email`), with field values under
 * `data.config`. The executor was written against a different shape:
 * `type` is the step itself and the fields sit flat on `data`.
 *
 * Nothing normalised between them, so a workflow saved in the builder could
 * never execute: the executor looked for `node.type === 'trigger'`, found only
 * `workflowNode`, and failed the run with "No trigger node found". These
 * helpers accept both shapes (executor-shaped graphs pass through untouched)
 * so old rows and new rows run the same way.
 */

export interface GraphNode {
  id: string;
  type: string;
  data?: Record<string, unknown>;
  position?: { x: number; y: number };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

const BUILDER_NODE_TYPE = 'workflowNode';

/**
 * Map one builder node onto the executor's vocabulary.
 *
 * `wait` is the one node whose field names differ, not just their nesting: the
 * builder edits `seconds`, the executor reads `duration` + `unit`.
 */
export function normalizeWorkflowNode(node: GraphNode): GraphNode {
  if (node.type !== BUILDER_NODE_TYPE) return node;

  const data = node.data ?? {};
  const nodeType = typeof data.nodeType === 'string' ? data.nodeType : '';
  if (!nodeType) return node;

  const config = (
    data.config && typeof data.config === 'object' ? data.config : {}
  ) as Record<string, unknown>;

  if (nodeType === 'wait') {
    const seconds = Number(config.seconds ?? config.duration ?? 0);
    return {
      ...node,
      type: 'wait',
      data: {
        ...data,
        ...config,
        duration: Number.isFinite(seconds) ? seconds : 0,
        unit: typeof config.unit === 'string' ? config.unit : 'seconds',
      },
    };
  }

  // Action/condition/trigger fields are the same names, only nested one level
  // deeper in the builder (`data.config.subject` vs `data.subject`).
  return { ...node, type: nodeType, data: { ...data, ...config } };
}

export function normalizeWorkflowNodes(nodes: GraphNode[]): GraphNode[] {
  return nodes.map(normalizeWorkflowNode);
}

/**
 * Edges for a saved graph.
 *
 * Rows saved before the builder persisted edges have none, and an executor
 * with no edges only ever reaches the trigger. The builder lays steps out top
 * to bottom, so when there are no edges at all and every node has a canvas
 * position, chain them by Y. Never touches a graph that has edges.
 */
export function normalizeWorkflowEdges(nodes: GraphNode[], edges: GraphEdge[]): GraphEdge[] {
  if (edges.length > 0) return edges;
  if (nodes.length < 2) return [];
  if (!nodes.every((n) => n.position && Number.isFinite(n.position.y))) return [];

  const ordered = [...nodes].sort((a, b) => a.position!.y - b.position!.y);
  return ordered.slice(0, -1).map((node, i) => ({
    id: `${node.id}->${ordered[i + 1]!.id}`,
    source: node.id,
    target: ordered[i + 1]!.id,
  }));
}
