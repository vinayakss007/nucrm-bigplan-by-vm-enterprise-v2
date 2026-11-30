import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RealtimeSDK } from '@/lib/sdk/realtime';

class FakeEventSource {
  static instances = 0;
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onopen: (() => void) | null = null;
  close = vi.fn();
  constructor() { FakeEventSource.instances++; }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.instances = 0;
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, json: async () => ({ ticket: 't1' }),
  }) as Response));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('#4125: SSE reconnect timers cannot outlive a disconnect', () => {
  it('disconnect cancels a queued reconnect', async () => {
    const sdk = new RealtimeSDK({ baseUrl: 'http://localhost', apiKey: 'k', reconnectInterval: 100 });
    await sdk.connect();
    const stream = (sdk as unknown as { eventSource: FakeEventSource }).eventSource;
    stream.onerror?.();
    expect(FakeEventSource.instances).toBe(1);
    sdk.disconnect();
    vi.advanceTimersByTime(500);
    expect(FakeEventSource.instances).toBe(1);
  });

  it('a live stream still reconnects after the interval', async () => {
    const sdk = new RealtimeSDK({ baseUrl: 'http://localhost', apiKey: 'k', reconnectInterval: 100 });
    await sdk.connect();
    (sdk as unknown as { eventSource: FakeEventSource }).eventSource.onerror?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(FakeEventSource.instances).toBe(2);
    sdk.disconnect();
  });

  it('the logs page clears its reconnect timer on unmount', () => {
    const src = readFileSync(join(process.cwd(), 'app', 'superadmin', 'logs', 'page.tsx'), 'utf8');
    expect(src).toMatch(/reconnectTimer = setTimeout\(connect, 3000\)/);
    expect(src).toMatch(/if \(reconnectTimer\) clearTimeout\(reconnectTimer\)/);
    expect(src).toMatch(/es\.onerror = \(\) => \{\s*if \(!mounted\) return;/);
  });
});
