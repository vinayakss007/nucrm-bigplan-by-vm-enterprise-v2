/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4768 — `components/tenant/ai/ai-assistant.tsx` was a stub that returned
 * null: the `/api/tenant/ai` actions (draft_email, score_lead, predict_deal,
 * suggest_followup) had no UI at all, while the record pages duplicated three
 * other AI actions in a separate component.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { formatAiResult } from '@/components/tenant/ai/assistant-format';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4768 the AI assistant renders real actions', () => {
  it('the stub is now a panel wired to existing endpoints', () => {
    const source = read('components/tenant/ai/ai-assistant.tsx');
    expect(source).not.toMatch(/return null/);
    for (const endpoint of [
      '/api/tenant/ai/insights',
      '/api/tenant/ai/summarize',
      '/api/tenant/ai/email-draft',
      "'/api/tenant/ai'",
    ]) {
      expect(source, `assistant must call ${endpoint}`).toContain(endpoint);
    }
    expect(source).toContain('formatAiResult');
  });

  it('both record pages mount it and the duplicate panel is gone', () => {
    for (const page of ['app/tenant/contacts/[id]/page.tsx', 'app/tenant/deals/[id]/page.tsx']) {
      const source = read(page);
      expect(source).toContain('AIAssistant');
      expect(source).not.toContain('RecordAiActions');
    }
    expect(existsSync(`${ROOT}components/tenant/ai/record-ai-actions.tsx`)).toBe(false);
  });

  it('formats structured and plain model answers for display', () => {
    expect(formatAiResult('hello')).toBe('hello');
    expect(formatAiResult({ score: 82, next_action: 'Call' })).toBe('score: 82\nnext action: Call');
    expect(formatAiResult(['a', 'b'])).toBe('• a\n• b');
    expect(formatAiResult(null)).toBe('No result returned.');
  });
});
