/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { interpolateContactFields, buildSequenceEmailPayload } from '@/lib/cron/sequence-steps';

const contact = {
  email: 'ada@example.com',
  doNotContact: false,
  firstName: 'Ada',
  lastName: 'Lovelace',
};

describe('sequence contact interpolation', () => {
  it('replaces the placeholders the builder advertises', () => {
    expect(interpolateContactFields('Hi {{first_name}} {{last_name}} <{{email}}>', contact))
      .toBe('Hi Ada Lovelace <ada@example.com>');
  });

  it('tolerates whitespace inside the braces and mixed case', () => {
    expect(interpolateContactFields('Hi {{ first_name }} / {{First_Name}}', contact))
      .toBe('Hi Ada / Ada');
  });

  it('leaves unknown placeholders visible instead of silently emptying them', () => {
    expect(interpolateContactFields('Hi {{first_name}}, {{company}} news', contact))
      .toBe('Hi Ada, {{company}} news');
  });

  it('renders a missing field as empty rather than "null"', () => {
    expect(interpolateContactFields('Hi {{first_name}}', { ...contact, firstName: null }))
      .toBe('Hi ');
  });

  it('returns the template untouched when there is no contact', () => {
    expect(interpolateContactFields('Hi {{first_name}}', null)).toBe('Hi {{first_name}}');
  });

  it('uses the named template when the step has no body of its own', () => {
    // buildSequenceEmailPayload signs the unsubscribe link.
    process.env.UNSUBSCRIBE_SECRET = process.env.UNSUBSCRIBE_SECRET || 'test-secret';
    const enrollment = {
      id: 'e1', tenantId: 't1', sequenceId: 's1', contactId: 'c1', currentStep: 1,
      nextStepAt: new Date(), status: 'active', contact,
    };
    const step = {
      id: 'st1', sequenceId: 's1', stepNumber: 1, stepType: 'email',
      subject: null, body: null, content: null, templateId: 'tpl1',
    };
    const message = buildSequenceEmailPayload(enrollment, step, {
      subject: 'Hello {{first_name}}',
      bodyHtml: '<p>Welcome {{first_name}}</p>',
      bodyText: 'Welcome {{first_name}}',
    });
    expect(message.subject).toBe('Hello Ada');
    expect(message.bodyText).toContain('Welcome Ada');
  });
});
