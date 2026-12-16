/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4759 — `whatsapp` is allowed by chk_sequence_steps_step_type and the schema,
 * but the cron had no handler: it recorded the step as failed every time.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSequenceWhatsAppPayload } from '@/lib/cron/sequence-send';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4759 WhatsApp sequence steps', () => {
  it('builds the message from the step body and the contact phone', () => {
    const payload = buildSequenceWhatsAppPayload(
      {
        id: 'e1', tenantId: 't1', sequenceId: 's1', contactId: 'c1',
        currentStep: 1, nextStepAt: new Date(), status: 'active',
        contact: { email: null, phone: '+91 98765 43210', doNotContact: false },
      },
      { id: 'st1', sequenceId: 's1', stepNumber: 1, stepType: 'whatsapp', subject: null, body: 'Hi there', content: null },
    );
    expect(payload).toEqual({ stepId: 'st1', to: '+91 98765 43210', bodyText: 'Hi there' });
  });

  it('the cron sends WhatsApp through the shared claim/confirm flow', () => {
    const cron = read('app/api/cron/process-sequences/route.ts');
    expect(cron).toContain("step.stepType === 'whatsapp'");
    expect(cron).toContain('sendWhatsAppTextViaIntegration');
    expect(cron).toContain('confirmStepSend');
    expect(cron).toContain('claimStepLog');
  });

  it('the contact lookup carries the phone the step needs', () => {
    expect(read('lib/cron/sequence-steps.ts')).toContain('SELECT id, email, phone, do_not_contact FROM contacts');
  });

  it('the API and builder offer the step the DB CHECK already allows', () => {
    expect(read('lib/api/schemas/automation.ts')).toContain("z.enum(['email', 'task', 'delay', 'whatsapp'])");
    expect(read('components/tenant/sequence-builder.tsx')).toContain("value: 'whatsapp'");
  });
});
