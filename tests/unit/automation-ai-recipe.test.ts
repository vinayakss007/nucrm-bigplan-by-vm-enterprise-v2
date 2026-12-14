/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyAutomationPlan, parseAiAutomationPlan } from '@/lib/automation/ai-recipe';
import { AUTOMATION_ACTION_TYPES } from '@/lib/automation/vocabulary';

describe('parseAiAutomationPlan', () => {
  it('accepts a plan built from real triggers and actions', () => {
    const plan = parseAiAutomationPlan(JSON.stringify({
      name: 'Nudge after a lead arrives',
      description: 'Notify the owner and create a task',
      trigger_type: 'lead.created',
      actions: [
        { type: 'send_notification', config: { title: 'New lead', body: 'Follow up with {{first_name}}' } },
        { type: 'create_task', config: { title: 'Call the lead', priority: 'high' } },
      ],
    }));

    expect(plan.ai).toBe(true);
    expect(plan.name).toBe('Nudge after a lead arrives');
    expect(plan.trigger_type).toBe('lead.created');
    expect(plan.actions).toEqual([
      { type: 'send_notification', config: { title: 'New lead', body: 'Follow up with {{first_name}}' } },
      { type: 'create_task', config: { title: 'Call the lead', priority: 'high' } },
    ]);
  });

  it('reads fenced JSON', () => {
    const plan = parseAiAutomationPlan('```json\n{"trigger_type":"deal.won","actions":[{"type":"send_email","config":{"subject":"Thanks"}}]}\n```');
    expect(plan.ai).toBe(true);
    expect(plan.trigger_type).toBe('deal.won');
  });

  it('is a no-op on unreadable answers', () => {
    for (const raw of ['nope', '[]', 'null', '{"actions":[]}', '{"actions":[{"type":"made_up"}]}']) {
      expect(parseAiAutomationPlan(raw)).toEqual(emptyAutomationPlan());
    }
  });

  it('falls back to a dispatched trigger when the model names a dead one', () => {
    const plan = parseAiAutomationPlan('{"trigger_type":"schedule.daily","actions":[{"type":"send_notification"}]}');
    expect(plan.trigger_type).toBe('contact.created');
  });

  it('drops unknown actions, caps the list, and coerces scalar config only', () => {
    const plan = parseAiAutomationPlan(JSON.stringify({
      trigger_type: 'ticket.created',
      actions: [
        { type: 'made_up', config: {} },
        { type: 'send_email', config: { subject: 'Hi', count: 2, ok: true, nested: { a: 1 }, list: [1, 2] } },
        { type: 'create_task', config: {} },
        { type: 'create_deal', config: {} },
        { type: 'remove_tag', config: {} },
      ],
    }));

    expect(plan.actions).toHaveLength(3);
    expect(plan.actions[0]).toEqual({ type: 'send_email', config: { subject: 'Hi', count: '2', ok: 'true' } });
  });

  it('caps config key and value lengths', () => {
    const plan = parseAiAutomationPlan(JSON.stringify({
      actions: [{ type: 'send_email', config: { ['k'.repeat(200)]: 'v'.repeat(2000) } }],
    }));
    const [key] = Object.keys(plan.actions[0]!.config);
    expect(key!.length).toBeLessThanOrEqual(60);
    expect(plan.actions[0]!.config[key!]!.length).toBeLessThanOrEqual(500);
  });
});

describe('automation vocabulary drift', () => {
  it('AUTOMATION_ACTION_TYPES is exactly the executeAction switch', () => {
    const source = readFileSync(join(process.cwd(), 'lib/automation/engine.ts'), 'utf8');
    const fromSwitch = source.slice(source.indexOf('async function executeAction'));
    const cases = new Set([...fromSwitch.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]));
    expect([...cases].sort()).toEqual([...AUTOMATION_ACTION_TYPES].sort());
  });
});
