/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4625 — prebuilt flow recipes for the visual workflow engine.
 *
 * Three layers, all against the real code:
 *  1. the catalog is well formed (unique ids, one trigger, a connected acyclic
 *     graph, executor-understood node kinds, dispatches that exist, modules
 *     that exist);
 *  2. `POST /api/tenant/workflows` installs a recipe as a DRAFT row whose
 *     nodes/edges/trigger are exactly the recipe's;
 *  3. the real `executeWorkflow` walks that stored graph node by node (a dry
 *     run, so the walk is observed through its execution logs and no action
 *     performs a side effect).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeOutbox } from '../helpers/workflow-outbox-fake';
import { NextRequest } from 'next/server';
import {
  FLOW_RECIPES,
  getFlowRecipe,
  type FlowRecipe,
} from '@/lib/automation/flow-recipes';
import { WORKFLOW_TRIGGER_EVENTS } from '@/lib/automation/workflow-trigger';
import { readScheduleCron } from '@/lib/automation/cron-match';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '77777777-7777-4777-8777-777777777777';
const WF = '44444444-4444-4444-8444-444444444444';
const EXEC = '55555555-5555-4555-8555-555555555555';

const h = vi.hoisted(() => ({
  selectQueue: [] as Record<string, unknown>[][],
  inserts: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
}));

// #5304: outbox rows live in memory; this harness models no outbox table.
vi.mock('@/lib/automation/workflow-outbox', async (orig) =>
  (await import('../helpers/workflow-outbox-fake')).workflowOutboxFake(await orig()));
vi.mock('@/drizzle/db', () => {
  const makeInsert = () => ({
    values: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
      const batch = Array.isArray(rows) ? rows : [rows];
      h.inserts.push(...batch);
      return { returning: async () => [{ id: '55555555-5555-4555-8555-555555555555', ...batch[0] }] };
    },
  });
  const makeUpdate = () => ({
    set: (values: Record<string, unknown>) => {
      h.updates.push(values);
      return { where: async () => undefined };
    },
  });
  const tx = { insert: makeInsert, update: makeUpdate };
  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => h.selectQueue.shift() ?? [] }),
        }),
      }),
      insert: makeInsert,
      update: makeUpdate,
      transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
      query: {},
    },
  };
});

vi.mock('@/lib/email/service', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn(async () => ({ id: 'n-1' })) }));
vi.mock('@/lib/security/ssrf', () => ({ safeFetch: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/capture-error', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/cron/tenant-scope', () => ({
  sweepTenants: vi.fn(async () => ({ visited: 0, skipped: [], failed: [] })),
}));
vi.mock('@/lib/automation/send-channels', () => ({
  runSmsChannelAction: vi.fn(),
  runWhatsAppChannelAction: vi.fn(),
}));
vi.mock('@/lib/rbac/approval-workflows', () => ({ requestApproval: vi.fn() }));

vi.mock('@/lib/auth/middleware', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/middleware')>('@/lib/auth/middleware');
  return { ...actual, requireAuth: vi.fn(), can: () => true };
});
vi.mock('@/lib/api/mutating-rate-limit', () => ({ rateLimitMutating: async () => null }));
vi.mock('@/lib/api/with-api-route', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/with-api-route')>('@/lib/api/with-api-route');
  return { ...actual, withApiRoute: <C,>(fn: (request: NextRequest, context: C) => unknown) => fn };
});

const { requireAuth } = await import('@/lib/auth/middleware');
const { POST } = await import('@/app/api/tenant/workflows/route');
const { executeWorkflow } = await import('@/lib/automation/workflow-executor');

const request = (body: unknown) =>
  new NextRequest(new URL('/api/tenant/workflows', 'http://localhost:3000'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  fakeOutbox.reset();
  h.selectQueue.length = 0;
  h.inserts.length = 0;
  h.updates.length = 0;
  (requireAuth as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: USER,
    tenantId: TENANT,
    roleSlug: 'admin',
    permissions: { all: true },
    isAdmin: true,
    isSuperAdmin: false,
  });
});

// Node kinds the executor switches on (workflow-executor.ts + workflow-action-node.ts).
const EXECUTOR_NODE_KINDS = new Set([
  'trigger',
  'condition',
  'wait',
  'approval',
  'action_send_email',
  'action_send_sms',
  'action_send_whatsapp',
  'action_create_task',
  'action_update_contact',
  'action_add_tag',
  'action_send_notification',
  'action_fire_webhook',
  'action_create_deal',
  'action_assign_contact',
  'action_log_call',
]);

/** Depth-first ids reachable from the trigger, cycle-safe. */
function reachable(recipe: FlowRecipe): string[] {
  const bySource = new Map<string, string[]>();
  for (const edge of recipe.edges) {
    bySource.set(edge.source, [...(bySource.get(edge.source) ?? []), edge.target]);
  }
  const seen: string[] = [];
  const visit = (id: string) => {
    if (seen.includes(id)) return;
    seen.push(id);
    for (const target of bySource.get(id) ?? []) visit(target);
  };
  visit(recipe.nodes[0]!.id);
  return seen;
}

describe('flow recipe catalog (#4625)', () => {
  it('ships recipes for the capture → warm → engage → book → track loop', () => {
    const stages = new Set(FLOW_RECIPES.map((recipe) => recipe.stage));
    for (const stage of ['capture', 'warm', 'engage', 'book', 'track']) {
      expect(stages.has(stage as FlowRecipe['stage']), stage).toBe(true);
    }
  });

  it('has unique ids and names, and every id resolves', () => {
    expect(new Set(FLOW_RECIPES.map((r) => r.id)).size).toBe(FLOW_RECIPES.length);
    expect(new Set(FLOW_RECIPES.map((r) => r.name)).size).toBe(FLOW_RECIPES.length);
    for (const recipe of FLOW_RECIPES) expect(getFlowRecipe(recipe.id)).toBe(recipe);
    expect(getFlowRecipe('does-not-exist')).toBeUndefined();
  });

  for (const recipe of FLOW_RECIPES) {
    describe(recipe.id, () => {
      it('starts at exactly one trigger and reaches every node through the edges', () => {
        const triggers = recipe.nodes.filter((n) => n.data.nodeType === 'trigger');
        expect(triggers).toHaveLength(1);
        expect(recipe.nodes[0]!.data.nodeType).toBe('trigger');
        expect(reachable(recipe).sort()).toEqual(recipe.nodes.map((n) => n.id).sort());
        expect(recipe.edges).toHaveLength(recipe.nodes.length - 1);
      });

      it('only wires edges between existing nodes', () => {
        const ids = new Set(recipe.nodes.map((n) => n.id));
        for (const edge of recipe.edges) {
          expect(ids.has(edge.source), `${edge.id} source`).toBe(true);
          expect(ids.has(edge.target), `${edge.id} target`).toBe(true);
        }
        expect(new Set(recipe.nodes.map((n) => n.id)).size).toBe(recipe.nodes.length);
        expect(new Set(recipe.edges.map((e) => e.id)).size).toBe(recipe.edges.length);
      });

      it('uses only node kinds the executor understands', () => {
        for (const node of recipe.nodes) {
          expect(EXECUTOR_NODE_KINDS.has(node.data.nodeType), node.data.nodeType).toBe(true);
        }
      });

      it('has a trigger the dispatcher can actually fire', () => {
        if (recipe.triggerType === 'event') {
          const { entity, event } = recipe.triggerConfig as { entity: string; event: string };
          expect(
            WORKFLOW_TRIGGER_EVENTS.some((e) => e.entity === entity && e.event === event),
            `${entity}.${event}`,
          ).toBe(true);
        } else if (recipe.triggerType === 'schedule') {
          expect(readScheduleCron(recipe.triggerConfig)).toBeTruthy();
        } else {
          expect(recipe.triggerType).toBe('manual');
        }
      });
    });
  }
});

describe('installing a recipe through POST /api/tenant/workflows (#4625)', () => {
  const recipe = getFlowRecipe('capture-form-lead')!;

  it('stores the recipe graph as an inactive draft', async () => {
    const res = await POST(request({ recipe: recipe.id }));

    expect(res.status).toBe(201);
    const workflowRow = h.inserts.find((row) => 'triggerType' in row);
    expect(workflowRow).toMatchObject({
      name: recipe.name,
      description: recipe.description,
      triggerType: 'event',
      triggerConfig: { entity: 'form', event: 'submitted' },
      status: 'draft',
      isActive: false,
      nodes: recipe.nodes,
      edges: recipe.edges,
    });
  });

  it('mirrors the recipe nodes into workflow_actions like a builder save', async () => {
    await POST(request({ recipe: recipe.id }));

    const actions = h.inserts.filter((row) => 'actionType' in row);
    expect(actions.map((a) => a.actionType)).toEqual(
      recipe.nodes.slice(1).map((n) => n.data.nodeType.replace(/^action_/, '')),
    );
  });

  it('lets the request override the recipe fields it supplies', async () => {
    await POST(request({ recipe: recipe.id, name: '  My capture flow  ' }));

    const workflowRow = h.inserts.find((row) => 'triggerType' in row);
    expect(workflowRow).toMatchObject({ name: 'My capture flow' });
  });

  it('rejects an unknown recipe instead of creating an empty workflow', async () => {
    const res = await POST(request({ recipe: 'no-such-recipe' }));

    expect(res.status).toBe(400);
    expect(h.inserts).toHaveLength(0);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });
});

/** Condition config → an input context that makes every condition pass. */
function contextSatisfying(recipe: FlowRecipe): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};
  const setNested = (path: string, value: unknown) => {
    const keys = path.split('.');
    let cursor = ctx;
    for (const key of keys.slice(0, -1)) {
      const next = (cursor[key] as Record<string, unknown> | undefined) ?? {};
      cursor[key] = next;
      cursor = next;
    }
    cursor[keys[keys.length - 1]!] = value;
  };
  for (const node of recipe.nodes) {
    if (node.data.nodeType !== 'condition') continue;
    const { field, operator, value } = node.data.config as {
      field: string;
      operator: string;
      value: unknown;
    };
    const satisfied =
      operator === 'greater_than' ? Number(value) + 1
        : operator === 'less_than' ? Number(value) - 1
          : operator === 'not_equals' ? `${String(value)}-other`
            : operator === 'is_empty' ? null
              : value;
    setNested(field, satisfied);
  }
  return ctx;
}

describe('the executor walks every recipe graph (#4625)', () => {
  for (const recipe of FLOW_RECIPES) {
    it(`${recipe.id}: the row POST stores is walked node by node on a dry run`, async () => {
      // Install through the real route, then hand THAT stored row to the
      // executor: the round trip is recipe → API row → graph walk.
      await POST(request({ recipe: recipe.id }));
      const stored = h.inserts.find((row) => 'triggerType' in row);
      expect(stored).toBeTruthy();
      h.selectQueue.push([{ id: WF, metadata: null, ...stored }]);
      h.inserts.length = 0;

      const executionId = await executeWorkflow({
        tenantId: TENANT,
        workflowId: WF,
        dryRun: true,
        inputData: contextSatisfying(recipe),
      });

      expect(executionId).toBe(EXEC);
      const walked = h.inserts
        .map((row) => String(row.message ?? ''))
        .filter((message) => message.startsWith('Executing node:'))
        .map((message) => message.replace(/^Executing node: /, '').replace(/ \(.*$/, ''));
      expect(walked).toEqual(recipe.nodes.map((n) => n.data.nodeType));
      expect(h.updates.find((u) => u.status === 'completed')).toBeTruthy();
    });
  }
});
