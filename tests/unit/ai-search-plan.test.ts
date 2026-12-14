/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { fallbackSearchPlan, parseAiSearchPlan } from '@/lib/search/ai-plan';

describe('parseAiSearchPlan (#4692)', () => {
  it('accepts a well-formed plan', () => {
    const plan = parseAiSearchPlan(JSON.stringify({
      query: 'Acme',
      type: 'deals',
      filters: { stage: ['won'], valueMin: 10000, dateFrom: '2026-01-01' },
    }), 'ignored');

    expect(plan).toEqual({
      query: 'Acme',
      type: 'deals',
      filters: { stage: ['won'], valueMin: 10000, dateFrom: '2026-01-01' },
      ai: true,
    });
  });

  it('reads JSON inside a markdown fence', () => {
    const plan = parseAiSearchPlan('```json\n{"query":"globex","type":"contacts"}\n```', 'globex');
    expect(plan.ai).toBe(true);
    expect(plan.type).toBe('contacts');
    expect(plan.filters).toEqual({});
  });

  it('falls back to the plain query on invalid JSON or a non-object', () => {
    for (const raw of ['not json', '[]', '"string"', 'null']) {
      expect(parseAiSearchPlan(raw, ' fallback me ')).toEqual(fallbackSearchPlan('fallback me'));
    }
  });

  it('keeps only known, well-typed fields and drops everything else', () => {
    const plan = parseAiSearchPlan(JSON.stringify({
      query: 'x',
      type: 'not-a-type',
      filters: {
        status: ['new', 42, ' qualified '],
        stage: 'won',
        evil: ['DROP TABLE'],
        dateFrom: '2026-13-99',
        dateTo: '2026-02-01',
        valueMin: -5,
        valueMax: '2500',
      },
    }), 'x');

    expect(plan.type).toBe('all');
    expect(plan.filters).toEqual({ status: ['new', 'qualified'], dateTo: '2026-02-01', valueMax: 2500 });
  });

  it('caps list length and item length', () => {
    const many = Array.from({ length: 25 }, (_, i) => `v${i}`);
    const long = 'x'.repeat(500);
    const plan = parseAiSearchPlan(JSON.stringify({ query: 'q', filters: { tags: [...many, long] } }), 'q');

    expect(plan.filters.tags).toHaveLength(10);
    expect(plan.filters.tags!.every((t) => t.length <= 80)).toBe(true);
  });

  it('never returns an empty query when the model omits it', () => {
    const plan = parseAiSearchPlan('{"type":"tasks"}', 'keep me');
    expect(plan.query).toBe('keep me');
  });
});
