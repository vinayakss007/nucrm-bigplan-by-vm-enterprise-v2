/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { workflowSummary } from '@/lib/automation/workflow-summary';

const action = (nodeType: string) => ({ data: { nodeType } });

describe('workflowSummary (#4737)', () => {
  it('reads an event trigger and the steps in order', () => {
    expect(workflowSummary('event', 'deal.won', [
      action('action_send_email'),
      action('action_create_task'),
    ])).toBe('When Deal Won: Send Email → Create Task.');
  });

  it('names a non-event trigger by its kind', () => {
    expect(workflowSummary('manual', null, [action('action_send_notification')]))
      .toBe('When Manual: Send Notification.');
  });

  it('keeps a stored event the palette no longer offers instead of dropping it', () => {
    expect(workflowSummary('event', 'custom.thing', [])).toBe('When custom.thing: no action yet.');
  });

  it('falls back to the default event when none is chosen', () => {
    expect(workflowSummary('event', null, [])).toBe('When Contact Created: no action yet.');
  });

  it('de-duplicates repeated steps and ignores the trigger node', () => {
    expect(workflowSummary('event', 'lead.created', [
      { data: { nodeType: 'trigger' } },
      action('action_send_email'),
      action('action_send_email'),
    ])).toBe('When Lead Created: Send Email.');
  });

  it('humanizes an action type the label map does not know', () => {
    expect(workflowSummary('event', 'lead.created', [action('action_some_new_thing')]))
      .toBe('When Lead Created: Some New Thing.');
  });
});
