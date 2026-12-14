/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect } from 'vitest';
import { backTarget } from '@/lib/utils';

describe('backTarget (#4701)', () => {
  it('goes back when the tab has an earlier entry', () => {
    expect(backTarget(2)).toBe('back');
    expect(backTarget(12)).toBe('back');
  });

  it('falls back to the parent route on the first entry', () => {
    expect(backTarget(1)).toBe('fallback');
    expect(backTarget(0)).toBe('fallback');
  });
});
