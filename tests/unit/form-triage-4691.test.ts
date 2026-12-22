/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4691 — form triage: the model is advisory, the keyword rules are the floor.
 * A gateway failure, prose instead of JSON, or an intent outside the vocabulary
 * all fall back; none of them can fail the submission.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({ answer: '', fail: false, calls: 0 }));

vi.mock('@/lib/ai/gateway', () => ({
  chat: async () => {
    H.calls++;
    if (H.fail) throw new Error('provider down');
    return { text: H.answer };
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }));

const { ruleBasedTriage, triageFromAnswer, triageFormSubmission } = await import('@/lib/forms/triage');

const TENANT = '11111111-1111-4111-8111-111111111111';
const VALID = '{"spam":false,"intent":"pricing","confidence":88,"reason":"asks for a quote"}';

beforeEach(() => {
  H.answer = '';
  H.fail = false;
  H.calls = 0;
});

describe('form triage rules (#4691)', () => {
  it('flags link-heavy or spam-vocabulary text', () => {
    expect(ruleBasedTriage('visit http://a http://b http://c http://d').spam).toBe(true);
    expect(ruleBasedTriage('best casino bonus').spam).toBe(true);
    expect(ruleBasedTriage('I would like a quote').spam).toBe(false);
  });

  it('maps the main request to an intent', () => {
    expect(ruleBasedTriage('what is the price?').intent).toBe('pricing');
    expect(ruleBasedTriage('can we schedule a demo').intent).toBe('demo');
    expect(ruleBasedTriage('the app is broken, I want a refund').intent).toBe('complaint');
    expect(ruleBasedTriage('I am applying for a job').intent).toBe('job');
    expect(ruleBasedTriage('hello').intent).toBe('other');
  });

  it('labels itself as rules, never as AI', () => {
    expect(ruleBasedTriage('pricing').analyzedBy).toBe('rules');
  });
});

describe('form triage model answer (#4691)', () => {
  it('accepts a schema-valid answer and marks it AI', () => {
    expect(triageFromAnswer(VALID)).toMatchObject({ spam: false, intent: 'pricing', analyzedBy: 'ai' });
    expect(triageFromAnswer(`Sure:\n\`\`\`json\n${VALID}\n\`\`\``)?.intent).toBe('pricing');
  });

  it('rejects prose, malformed JSON and an intent outside the vocabulary', () => {
    expect(triageFromAnswer('sorry, cannot process')).toBeNull();
    expect(triageFromAnswer('{not json}')).toBeNull();
    expect(triageFromAnswer('{"spam":false,"intent":"hacking","confidence":90,"reason":"x"}')).toBeNull();
    expect(triageFromAnswer('{"spam":"yes","intent":"pricing","confidence":90,"reason":"x"}')).toBeNull();
  });
});

describe('form triage orchestration (#4691)', () => {
  it('uses the validated AI answer when there is one', async () => {
    H.answer = VALID;
    const triage = await triageFormSubmission({ tenantId: TENANT, text: 'pricing for 20 seats?' });
    expect(triage.analyzedBy).toBe('ai');
    expect(triage.intent).toBe('pricing');
    expect(H.calls).toBe(1);
  });

  it('falls back to the rules when the gateway fails', async () => {
    H.fail = true;
    const triage = await triageFormSubmission({ tenantId: TENANT, text: 'can we book a demo?' });
    expect(triage.analyzedBy).toBe('rules');
    expect(triage.intent).toBe('demo');
  });

  it('falls back to the rules when the answer is unusable', async () => {
    H.answer = 'I think this is probably a sales question.';
    const triage = await triageFormSubmission({ tenantId: TENANT, text: 'pricing please' });
    expect(triage.analyzedBy).toBe('rules');
    expect(triage.intent).toBe('pricing');
  });

  it('does not spend an AI call on an empty submission', async () => {
    const triage = await triageFormSubmission({ tenantId: TENANT, text: '   ' });
    expect(triage.analyzedBy).toBe('rules');
    expect(H.calls).toBe(0);
  });
});
