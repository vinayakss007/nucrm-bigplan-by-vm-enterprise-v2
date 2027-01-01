/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4754 — `schedule` and `webhook` trigger kinds were storable but had no
 * consumer: no cron executed scheduled workflows, and the inbound webhook route
 * only wrote records. This pins the wiring (the runner is registered, the route
 * is locked/authenticated, the inbound request reaches webhook-kind workflows).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CRON_JOBS } from '@/lib/cron/jobs';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4754 schedule and webhook triggers are executed', () => {
  it('the scheduled-workflow runner is a registered, guarded cron job', () => {
    const job = CRON_JOBS.find((j) => j.name === 'run-scheduled-workflows');
    expect(job).toBeTruthy();
    // Every five minutes (the runner's window is SCHEDULED_WORKFLOW_WINDOW_MS); the start minute is staggered (#5384-#5390).
    expect(job!.expectedEveryMs).toBe(5 * 60_000);
    expect(job!.sources.crontab || job!.sources.vercel || job!.sources.scheduler).toBe(true);

    const route = read('app/api/cron/run-scheduled-workflows/route.ts');
    expect(route).toContain('verifyCronSecret');
    expect(route).toContain('refuseIfCronLockHeld');
    expect(route).toContain("instrumentCronRun('run-scheduled-workflows'");
    expect(route).toContain('runDueScheduledWorkflows');
  });

  it('the runner executes active schedule workflows once per occurrence', () => {
    const runner = read('lib/automation/scheduled-workflows.ts');
    expect(runner).toContain("eq(workflows.triggerType, 'schedule')");
    expect(runner).toContain("eq(workflows.status, 'active')");
    expect(runner).toContain('workflowExecutions.startedAt, dueAt');
    expect(runner).toContain('executeWorkflow');
    expect(runner).toContain('sweepTenants');
  });

  it('inbound webhooks dispatch webhook-kind workflows through the queue', () => {
    expect(read('app/api/webhooks/inbound/route.ts')).toContain('scheduleInboundWorkflows');
    expect(read('lib/webhooks/inbound-workflows.ts')).toContain("event: 'webhook.received'");

    const dispatch = read('lib/automation/dispatch.ts');
    expect(dispatch).toContain("payload.event === 'webhook.received'");
    expect(dispatch).toContain("eq(workflows.triggerType, 'webhook')");
  });

  it('the builder can store the schedule expression', () => {
    const controls = read('components/tenant/workflow-trigger-controls.tsx');
    expect(controls).toContain("triggerType === 'schedule'");
    expect(controls).toContain('scheduleCron');

    const builder = read('components/tenant/workflow-builder.tsx');
    expect(builder).toContain('WorkflowTriggerControls');
    expect(builder).toContain("buildTriggerConfig(");
    expect(read("components/tenant/workflow-trigger-policy.tsx")).toContain("{ cron: input.cron.trim() }");
  });
});
