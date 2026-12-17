/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4787 — when every AI provider timed out, `scoreLead` threw and the whole
 * bulk scoring run failed. AI is not load-bearing: the deterministic profile
 * score is the fallback, while "no provider configured" stays a real error.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { deterministicContactScore } from '@/lib/ai/scoring';

describe('#4787 lead scoring survives a provider timeout', () => {
  it('scores a complete qualified contact above a bare new one', () => {
    const rich = deterministicContactScore({
      email: 'ada@acme.test',
      phone: '+15551234567',
      jobTitle: 'CTO',
      tags: ['vip'],
      leadStatus: 'qualified',
      lifecycleStage: 'mql',
    });
    const bare = deterministicContactScore({ leadStatus: 'new' });

    expect(rich.score).toBeGreaterThan(bare.score);
    expect(rich.factors['status_qualified']).toBe(30);
    expect(rich.reason).toContain('deterministic');
  });

  it('is clamped to 0-100 and penalises unqualified leads', () => {
    const perfect = deterministicContactScore({
      email: 'a', phone: 'b', jobTitle: 'c', tags: ['1', '2', '3', '4'],
      leadStatus: 'qualified', lifecycleStage: 'customer',
    });
    expect(perfect.score).toBeLessThanOrEqual(100);
    expect(deterministicContactScore({ leadStatus: 'unqualified' }).score).toBe(0);
    expect(deterministicContactScore({}).score).toBe(0);
  });

  it('scoreLead falls back only for provider failures, never for configuration', () => {
    const source = readFileSync(new URL('../../lib/ai/scoring.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/if \(isProviderConfigState\(err\)\) throw err;/);
    expect(source).toContain('deterministicContactScore(lead)');
    expect(source).toContain('ai-scoring: deterministic fallback');
  });
});
