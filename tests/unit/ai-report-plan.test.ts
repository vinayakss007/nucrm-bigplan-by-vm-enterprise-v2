/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { fallbackReportPlan, parseAiReportPlan } from '@/lib/reports/ai-plan';
import { REPORT_COLUMNS } from '@/lib/reports/report-columns';

describe('parseAiReportPlan (#4691)', () => {
  it('accepts a plan whose type, columns and filters are all real', () => {
    const plan = parseAiReportPlan(JSON.stringify({
      name: 'Won deals this quarter',
      type: 'deals',
      columns: ['title', 'amount', 'stage'],
      filters: [{ column: 'stage', op: 'equals', value: 'won' }],
    }));

    expect(plan).toEqual({
      name: 'Won deals this quarter',
      type: 'deals',
      columns: ['title', 'amount', 'stage'],
      filters: [{ column: 'stage', op: 'equals', value: 'won' }],
      ai: true,
    });
  });

  it('reads fenced JSON', () => {
    const plan = parseAiReportPlan('```json\n{"type":"leads","columns":["email"]}\n```');
    expect(plan.ai).toBe(true);
    expect(plan.type).toBe('leads');
    expect(plan.columns).toEqual(['email']);
  });

  it('is a no-op on invalid JSON, so the current form is kept', () => {
    for (const raw of ['nope', '[]', 'null', '"x"']) {
      expect(parseAiReportPlan(raw)).toEqual(fallbackReportPlan());
    }
  });

  it('drops columns and filters that do not belong to the chosen type', () => {
    const plan = parseAiReportPlan(JSON.stringify({
      type: 'contacts',
      columns: ['email', 'amount', 'not_a_column', 42],
      filters: [
        { column: 'amount', op: 'gt', value: '10' },      // deals-only column
        { column: 'email', op: 'nope', value: 'a@b.c' },   // unknown op → equals
        { column: 'email', op: 'contains', value: '' },    // blank value dropped
      ],
    }));

    expect(plan.columns).toEqual(['email']);
    expect(plan.filters).toEqual([{ column: 'email', op: 'equals', value: 'a@b.c' }]);
  });

  it('defaults to the first columns of the type when none survive', () => {
    const plan = parseAiReportPlan('{"type":"companies","columns":["nope"]}');
    expect(plan.columns).toEqual(REPORT_COLUMNS.companies.slice(0, 5));
  });

  it('only accepts report types the custom form can build', () => {
    expect(parseAiReportPlan('{"type":"pipeline"}').type).toBe('contacts');
    expect(parseAiReportPlan('{"type":"revenue"}').type).toBe('contacts');
    expect(parseAiReportPlan('{"type":"deals"}').type).toBe('deals');
  });

  it('caps columns and filters and always has a name', () => {
    const plan = parseAiReportPlan(JSON.stringify({
      type: 'contacts',
      columns: Array.from({ length: 40 }, (_, i) => (i === 0 ? 'email' : `x${i}`)),
      filters: Array.from({ length: 40 }, () => ({ column: 'email', op: 'equals', value: 'a@b.c' })),
    }));

    expect(plan.columns.length).toBeLessThanOrEqual(12);
    expect(plan.filters.length).toBeLessThanOrEqual(8);
    expect(plan.name).toBe('contacts report');
  });
});
