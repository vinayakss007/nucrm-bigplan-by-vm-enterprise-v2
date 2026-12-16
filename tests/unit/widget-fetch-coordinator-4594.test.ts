/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4594/#4593 — when the dashboard batch request fails, the widget fetches
 * fall back to individual requests. That fallback used to release all of them
 * at once (~13 concurrent requests, each pinning a pooled DB connection), which
 * amplified the pool pressure that made the batch fail. The fallback must stay
 * bounded while still loading every widget.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchWidgetData } from '@/hooks/widget-fetch-coordinator';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('widget fetch fallback concurrency (#4594/#4593)', () => {
  it('never runs more than 4 direct fetches at once when the batch fails', async () => {
    const paths = Array.from({ length: 10 }, (_, i) => `/api/tenant/dashboard/widgets/fake-${i}`);
    let inFlight = 0;
    let maxInFlight = 0;
    let batchCalls = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/tenant/dashboard/batch')) {
        batchCalls++;
        return new Response('pool saturated', { status: 503 });
      }
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight--;
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));

    // All widgets mount together: one batch attempt, then the fallback.
    const results = await Promise.all(paths.map(path => fetchWidgetData(path)));

    expect(batchCalls).toBe(1);
    expect(results).toHaveLength(paths.length);
    expect(results.every(r => r.status === 200)).toBe(true);
    // The old code reached 10 here; the bounded fallback holds at 4.
    expect(maxInFlight).toBeLessThanOrEqual(4);
    // And it is still parallel, not accidentally serialized to 1.
    expect(maxInFlight).toBeGreaterThan(1);
  });
});
