/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 *
 * The remaining shared client fetchers deadline their calls, same policy as
 * apiFetch/fetchJsonSafe (client-fetch-timeout.test.ts): caller signal wins,
 * FormData/Blob uploads exempt. Each case stubs fetch and asserts the
 * signal that reached it — a hung endpoint must become the caller's
 * existing failure path, not a permanently pending promise on a
 * user-action path (query retry loop, destructive-confirm pref read,
 * restore wizard, analytics connection slot, idle keepalive ping).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiFetcher } from '@/lib/query/client';
import { postDlqAction } from '@/lib/api/dlq-client';
import { verifyUploadedDocument } from '@/lib/documents/verify-upload';
import { fetchRestoreJson } from '@/lib/api/selective-restore-client';
import { clearPrefsCache, getConfirmDestructivePref } from '@/lib/client-prefs';
import { forceKeepAlive, startNeonKeepAlive, stopNeonKeepAlive } from '@/lib/keepalive';
import { track } from '@/lib/analytics/client';

type Seen = Array<{ url: unknown; init?: RequestInit }>;

function stubFetchOk(body: unknown = { ok: true }) {
  const seen: Seen = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }));
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearPrefsCache();
  stopNeonKeepAlive();
});

describe('apiFetcher (query client) carries the deadline', () => {
  it('passes a signal with and without caller headers', async () => {
    const seen = stubFetchOk({ data: [] });
    await apiFetcher('/api/tenant/deals');
    await apiFetcher('/api/tenant/deals', { 'x-invite-token': 't' });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.init?.headers).toBeUndefined();
    expect(seen[1]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[1]?.init?.headers).toEqual({ 'x-invite-token': 't' });
  });
});

describe('leaf client fetchers carry the deadline', () => {
  it('postDlqAction', async () => {
    const seen = stubFetchOk({ ok: true });
    await postDlqAction({ action: 'retry', id: '1' });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('verifyUploadedDocument', async () => {
    const seen = stubFetchOk({ data: { adjusted: true, declaredBytes: 10, measuredBytes: 10 } });
    const out = await verifyUploadedDocument('doc-1');
    expect(out.adjusted).toBe(true);
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('fetchRestoreJson deadlines JSON steps but exempts uploads', async () => {
    const seen = stubFetchOk({ ok: true });
    await fetchRestoreJson('/api/superadmin/selective-restore/backups');
    await fetchRestoreJson('/api/superadmin/selective-restore/restore', { method: 'POST', body: new FormData() });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[1]?.init?.signal).toBeUndefined();
  });

  it('getConfirmDestructivePref resolves to the default when the deadline aborts', async () => {
    const seen: Seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      seen.push({ url, init });
      throw new DOMException('The operation timed out', 'TimeoutError');
    }));
    await expect(getConfirmDestructivePref()).resolves.toBe('always');
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('keepalive ping carries the deadline', async () => {
    const seen = stubFetchOk({});
    startNeonKeepAlive({ forceEnable: true, checkInterval: 60_000 });
    forceKeepAlive();
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('analytics track() bounds its fire-and-forget fetch', async () => {
    const seen = stubFetchOk({});
    vi.stubGlobal('window', {});
    track('test_event', { a: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(seen[0]?.init?.keepalive).toBe(true);
  });
});

describe('embed widget fetches carry deadlines', () => {
  it('the served widget bounds load, analytics and submit fetches', () => {
    const src = readFileSync(join(process.cwd(), 'app/api/embed/form.js/route.ts'), 'utf8');
    // Guarded helper: older browsers without AbortSignal.timeout get undefined.
    expect(src).toContain('AbortSignal.timeout');
    expect(src.match(/deadlineSignal\(15000\)/g)).toHaveLength(3); // load + view + submit analytics
    expect(src).toContain('deadlineSignal(30000)'); // form submit
  });
});
