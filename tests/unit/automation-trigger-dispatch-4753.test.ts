/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4753 — the automation builder offered triggers nothing dispatched.
 *
 * `WORKFLOW_TRIGGER_EVENTS` listed `contact.updated`, `deal.lost`,
 * `task.created` and `task.completed`, but no route emitted them to
 * `scheduleAutomations` and `AUTOMATION_TRIGGER_EVENTS` (the automations
 * dialog's source of truth) did not contain them. A saved workflow or rule on
 * one of those events could never run.
 *
 * This pins both halves: the event is in the dispatched vocabulary, and a
 * route actually schedules it. The third test keeps the next builder addition
 * from re-opening the same gap.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { AUTOMATION_TRIGGER_EVENTS } from '@/lib/automation/vocabulary';
import { WORKFLOW_TRIGGER_EVENTS } from '@/lib/automation/workflow-trigger';
import { changedFieldKeys } from '@/lib/automation/changed-fields';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4753 - every offered trigger has a dispatch site', () => {
  it('the four events the builder offered are in the dispatched vocabulary', () => {
    for (const event of ['contact.updated', 'deal.lost', 'task.created', 'task.completed']) {
      expect(AUTOMATION_TRIGGER_EVENTS).toContain(event);
    }
  });

  it('each event is scheduled from a production route', () => {
    const sites: Record<string, string> = {
      'contact.updated': 'app/api/tenant/contacts/[id]/route.ts',
      'deal.lost': 'lib/automation/deal-events.ts',
      'task.created': 'app/api/tenant/tasks/route.ts',
      'task.completed': 'app/api/tenant/tasks/[id]/route.ts',
    };
    for (const [event, file] of Object.entries(sites)) {
      expect(read(file), `${file} must dispatch ${event}`).toContain(`event: '${event}'`);
    }
  });

  it('every event the workflow builder offers is in the dispatched vocabulary', () => {
    for (const { entity, event } of WORKFLOW_TRIGGER_EVENTS) {
      expect(AUTOMATION_TRIGGER_EVENTS).toContain(`${entity}.${event}`);
    }
  });

  it('changedFieldKeys reports only real changes', () => {
    expect(changedFieldKeys({ a: 1, b: 'x', c: [1, 2] }, { a: 1, b: 'y', c: [1, 2] })).toEqual(['b']);
    expect(changedFieldKeys({ tags: ['a'] }, { tags: ['a'] })).toEqual([]);
    expect(changedFieldKeys({}, { city: 'Pune' })).toEqual(['city']);
    expect(changedFieldKeys({ a: 1 }, { a: 2, z: undefined })).toEqual(['a']);
  });
});
