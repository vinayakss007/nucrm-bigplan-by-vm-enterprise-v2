/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #3408 — a presigned PUT that the store refused is a failure the caller reads.
 *
 * The bytes go straight to the object store, so the PUT is the one hop outside
 * `fetchJsonSafe`: it answers no JSON, and before `putToPresignedUrl` each
 * uploader re-implemented (and could forget) the `res.ok` check. This suite
 * proves the shared helper reports a refusal as `{ ok:false }` instead of
 * letting the caller print "uploaded successfully", and pins the client-fetch
 * ratchet at zero so the next uploader cannot reintroduce a raw call site.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

import { putToPresignedUrl } from '@/lib/documents/upload';

function stubFetch(reply: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(reply));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' });

describe('putToPresignedUrl (#3408)', () => {
  it('is ok only when the store accepted the bytes', async () => {
    stubFetch(async () => ({ ok: true, status: 200 }) as Response);
    const result = await putToPresignedUrl('https://s3/signed', FILE, 'application/pdf');
    expect(result).toEqual({ ok: true, data: { status: 200 } });
  });

  it('reports an expired or refused link as a failure with the status', async () => {
    stubFetch(async () => ({ ok: false, status: 403 }) as Response);
    const result = await putToPresignedUrl('https://s3/signed', FILE, 'application/pdf');
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error.status).toBe(403);
    expect(result.error.message).toMatch(/expired|refused/i);
  });

  it('reports a network failure as a failure, never as success', async () => {
    stubFetch(async () => { throw new TypeError('Failed to fetch'); });
    const result = await putToPresignedUrl('https://s3/signed', FILE, 'application/pdf');
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error.status).toBe(0);
    expect(result.error.message).toMatch(/network/i);
  });

  it('reports an aborted upload as a failure, not an ok', async () => {
    stubFetch(async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });
    const result = await putToPresignedUrl('https://s3/signed', FILE, 'application/pdf', new AbortController().signal);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error.message).toMatch(/cancelled/i);
  });

  it('leaves the client-fetch ratchet at zero', () => {
    // Every browser PUT to a presigned URL goes through this helper now; the
    // guard's ledger is empty, so a new raw `fetch(` in client code fails CI
    // without an explicit, reviewed ledger entry (#3408).
    expect(JSON.parse(readFileSync('scripts/client-fetch-ledger.json', 'utf8'))).toEqual({});
  });
});
