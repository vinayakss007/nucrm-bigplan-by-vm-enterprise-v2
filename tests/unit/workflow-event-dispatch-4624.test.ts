/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4624 — one dispatched event reaches both automation systems.
 *
 * `scheduleAutomations` used to enqueue a job the worker answered with
 * `evaluateAutomations` only, so a visual workflow with an event trigger never
 * ran on that event. These pin the new path: rules first, then every active
 * workflow whose trigger_config names the entity+event, one failure isolated.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CONTACT = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  workflows: [] as Array<{ id: string }>,
  where: null as unknown,
  evaluateAutomations: vi.fn(async () => undefined),
  executeWorkflow: vi.fn(async () => 'exec-1'),
  logError: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db/rls', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db/rls')>('@/lib/db/rls');
  return {
    ...actual,
    withFreshTenantPin: <T>(_tenantId: string, _userId: string | undefined, fn: () => Promise<T>): Promise<T> => fn(),
  };
});
vi.mock('@/lib/db/tenant-carrier', () => ({ getTenantCarrier: () => undefined }));
vi.mock('@/lib/errors-server', () => ({ logError: h.logError }));
vi.mock('@/lib/automation/engine', () => ({ evaluateAutomations: h.evaluateAutomations }));
vi.mock('@/lib/automation/workflow-executor', () => ({ executeWorkflow: h.executeWorkflow }));
vi.mock('@/drizzle/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (predicate: unknown) => {
          h.where = predicate;
          return Promise.resolve(h.workflows);
        },
      }),
    }),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.workflows = [];
  h.where = null;
  h.executeWorkflow.mockResolvedValue('exec-1');
});

describe('processTriggerEvent (#4624)', () => {
  it('runs the automation rules first, then every matching event workflow', async () => {
    h.workflows = [{ id: 'wf-1' }, { id: 'wf-2' }];
    const { processTriggerEvent } = await import('@/lib/automation/dispatch');

    await processTriggerEvent({
      tenantId: TENANT,
      userId: USER,
      event: 'meeting.created',
      data: { meeting_id: 'meeting-1' },
      contactId: CONTACT,
    });

    expect(h.evaluateAutomations).toHaveBeenCalledTimes(1);
    expect(h.executeWorkflow).toHaveBeenCalledTimes(2);
    expect(h.executeWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT,
      userId: USER,
      workflowId: 'wf-1',
      contactId: CONTACT,
      inputData: { meeting_id: 'meeting-1' },
    }));
  });

  it('selects only active event workflows in this tenant for this exact event', async () => {
    h.workflows = [{ id: 'wf-1' }];
    const { runEventWorkflows } = await import('@/lib/automation/dispatch');

    await runEventWorkflows({
      tenantId: TENANT,
      event: 'form.submitted',
      data: { form_id: 'form-1' },
    });

    const query = new PgDialect().sqlToQuery(h.where as never);
    expect(query.sql).toMatch(/"trigger_type"\s*=\s*\$/i);
    expect(query.sql).toMatch(/"status"\s*=\s*\$/i);
    expect(query.sql).toMatch(/trigger_config/i);
    expect(query.params).toEqual(expect.arrayContaining([
      TENANT, 'event', 'active', true, 'form', 'submitted',
    ]));
  });

  it('refuses a non-uuid tenant before it becomes a Postgres 22P02 (#4913)', async () => {
    const { processTriggerEvent } = await import('@/lib/automation/dispatch');

    await processTriggerEvent({ tenantId: 'test-tenant-001', event: 'meeting.created', data: {} });

    expect(h.evaluateAutomations).not.toHaveBeenCalled();
    expect(h.where, 'the workflow query must not run').toBeNull();
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'automation/processTriggerEvent',
      level: 'warning',
      captureToSentry: false,
    }));
  });

  it('refuses a non-uuid tenant on the exported workflow dispatcher too', async () => {
    const { runEventWorkflows } = await import('@/lib/automation/dispatch');

    await runEventWorkflows({ tenantId: 'not-a-uuid', event: 'lead.created', data: {} });

    expect(h.where).toBeNull();
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: 'automation/runEventWorkflows',
    }));
  });

  it('isolates a failing workflow so the others still run, and logs it', async () => {
    h.workflows = [{ id: 'wf-broken' }, { id: 'wf-ok' }];
    h.executeWorkflow.mockRejectedValueOnce(new Error('boom'));
    const { runEventWorkflows } = await import('@/lib/automation/dispatch');

    await runEventWorkflows({ tenantId: TENANT, event: 'lead.created', data: {} });

    expect(h.executeWorkflow).toHaveBeenCalledTimes(2);
    expect(h.logError).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.stringContaining('workflow-event'),
    }));
  });
});
