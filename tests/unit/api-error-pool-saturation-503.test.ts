/** apiError() answers a saturated pool with 503 + Retry-After, not a 500 that pages someone. */
import { describe, it, expect, vi } from 'vitest';

const captured = vi.hoisted(() => ({ sentry: 0, alerts: 0 }));
vi.mock('@sentry/nextjs', () => ({ captureException: () => { captured.sentry++; } }));
vi.mock('@/lib/critical-error-alert', () => ({ sendCriticalErrorAlert: async () => { captured.alerts++; } }));
vi.mock('@/lib/errors', () => ({ logError: vi.fn() }));

import { apiError } from '@/lib/api-error';

describe('apiError and a saturated pool', () => {
  it('returns 503 with Retry-After for a drizzle-wrapped pool timeout', async () => {
    const err = Object.assign(new Error('Failed query: begin\nparams: '), { cause: new Error('timeout exceeded when trying to connect') });
    const res = apiError(err);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('2');
    expect(await res.json()).toMatchObject({ error: { code: 'POOL_SATURATED' } });
    expect(captured.sentry).toBe(0);
    expect(captured.alerts).toBe(0);
  });

  it('still answers 500 for an ordinary failure', () => {
    expect(apiError(new Error('boom')).status).toBe(500);
  });
});
