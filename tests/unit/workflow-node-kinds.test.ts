import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { unknownNodeKinds, WORKFLOW_ACTION_TYPES } from '@/lib/automation/workflow-node-shape';

/** An unknown node kind used to be skipped silently: the run said "completed" and did nothing. */
describe('workflow node kinds', () => {
  it('accepts every kind the builder saves (API "type" and builder data.nodeType forms)', () => {
    expect(unknownNodeKinds([
      { id: 't', type: 'trigger' }, { id: 'c', type: 'condition' }, { id: 'w', type: 'wait' }, { id: 'a', type: 'approval' },
      { id: 'x', type: 'action_create_task' }, { id: 'y', type: 'workflowNode', data: { nodeType: 'action_send_email' } },
    ])).toEqual([]);
  });

  it('rejects an unknown kind and names the node', () => {
    expect(unknownNodeKinds([{ id: 'n1', type: 'action' }, { id: 'n2', type: 'action_teleport' }, { id: 'n3', type: 'workflowNode', data: { nodeType: 'mystery' } }]))
      .toEqual(['node n1: unknown type "action"', 'node n2: unknown type "action_teleport"', 'node n3: unknown type "mystery"']);
  });

  it('the supported list matches the executor switch exactly', () => {
    const src = readFileSync('lib/automation/workflow-action-node.ts', 'utf8');
    const cases = [...src.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]).sort();
    expect([...WORKFLOW_ACTION_TYPES].sort()).toEqual([...new Set(cases)].sort());
  });

  it('the executor reports an unknown kind as a failure instead of skipping it', () => {
    expect(readFileSync('lib/automation/workflow-executor.ts', 'utf8')).toMatch(/actionFailures\.push\(`node \$\{nodeId\}: unknown type/);
  });
});

describe('workflow node kinds: malformed input', () => {
  it('a node with no type is reported, not a crash', () => {
    expect(unknownNodeKinds([{ id: 'x' }])).toEqual(['node x: missing type']);
  });
});
