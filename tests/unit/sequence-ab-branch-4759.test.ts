/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4759 — A/B variants and step branch targets.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { chooseAbVariant, readAbVariants, readGotoStep } from '@/lib/cron/sequence-branch';

const ROOT = new URL('../..', import.meta.url).pathname;
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');

describe('#4759 A/B variants and branching', () => {
  it('is deterministic per seed and respects weights', () => {
    const variants = [{ key: 'a' }, { key: 'b' }];
    const first = chooseAbVariant(variants, 'enrollment-1:step-1');
    expect(chooseAbVariant(variants, 'enrollment-1:step-1')).toBe(first);

    const keys = new Set(Array.from({ length: 50 }, (_, i) => chooseAbVariant(variants, `e-${i}`)?.key));
    expect(keys).toEqual(new Set(['a', 'b']));

    expect(chooseAbVariant([{ key: 'a', weight: 0 }, { key: 'b', weight: 5 }], 'x')?.key).toBe('b');
    expect(chooseAbVariant([], 'x')).toBeNull();
  });

  it('drops malformed variants and reads a valid branch target', () => {
    expect(readAbVariants({
      ab_variants: [{ key: 'a' }, { key: 'a' }, { nope: 1 }, { key: 'b', subject: 'Hi', weight: 2 }],
    })).toEqual([{ key: 'a' }, { key: 'b', subject: 'Hi', weight: 2 }]);
    expect(readAbVariants({})).toEqual([]);
    expect(readGotoStep({ goto_step: 4 })).toBe(4);
    expect(readGotoStep({ goto_step: 0 })).toBeNull();
    expect(readGotoStep({ goto_step: 'x' })).toBeNull();
  });

  it('the cron applies the variant and the branch target', () => {
    const cron = read('app/api/cron/process-sequences/route.ts');
    expect(cron).toContain('chooseAbVariant(readAbVariants(step.metadata)');
    expect(cron).toContain('readGotoStep(step.metadata)');
    expect(read('lib/cron/sequence-steps.ts')).toContain('advanceOrCompleteStep(tx, tenantId, enrollment, branchStep)');
  });
});
