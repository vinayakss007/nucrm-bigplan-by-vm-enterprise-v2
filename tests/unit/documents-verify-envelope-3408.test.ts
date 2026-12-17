/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #3408 — the settle client reads the canonical failure envelope.
 *
 * `POST /api/tenant/documents/[id]/verify` now answers
 * `{ ok:false, error:{ code, message, details? } }`. Before, a 410/413 carried
 * `{ error: "…", declaredBytes, measuredBytes, removed }` at the top level, and
 * the client read those fields directly: migrating the route without the
 * reader would have turned "the document was removed because it did not fit"
 * into "nothing happened". Both shapes are pinned here, because a body from an
 * older build must not be mistaken for success either.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

import { verifyUploadedDocument } from '@/lib/documents/verify-upload';

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: status < 400,
    status,
    json: async () => body,
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('verifyUploadedDocument reads failures (#3408)', () => {
  it('reads a canonical 413: message, measured bytes and removal from error.details', async () => {
    stubFetch(413, {
      ok: false,
      error: {
        code: 'STORAGE_LIMIT_EXCEEDED',
        message: 'The uploaded file does not fit within this plan once measured',
        details: { declaredBytes: 1, measuredBytes: 104_857_600, removed: true },
      },
    });
    const outcome = await verifyUploadedDocument('doc-1');
    expect(outcome.status).toBe(413);
    expect(outcome.error).toBe('The uploaded file does not fit within this plan once measured');
    expect(outcome.declaredBytes).toBe(1);
    expect(outcome.measuredBytes).toBe(104_857_600);
    expect(outcome.removed).toBe(true);
  });

  it('reads a canonical 410 as removed, with the declared size', async () => {
    stubFetch(410, {
      ok: false,
      error: {
        code: 'STORED_OBJECT_MISSING',
        message: 'The stored object is not present; the document record was removed',
        details: { declaredBytes: 4096, measured: false },
      },
    });
    const outcome = await verifyUploadedDocument('doc-1');
    expect(outcome.removed).toBe(true);
    expect(outcome.declaredBytes).toBe(4096);
    expect(outcome.measuredBytes).toBeUndefined();
  });

  it('still reads the legacy top-level shape from an older build', async () => {
    stubFetch(413, {
      error: 'The uploaded file does not fit within this plan once measured',
      declaredBytes: 1,
      measuredBytes: 2048,
      removed: true,
    });
    const outcome = await verifyUploadedDocument('doc-1');
    expect(outcome.error).toBe('The uploaded file does not fit within this plan once measured');
    expect(outcome.measuredBytes).toBe(2048);
    expect(outcome.removed).toBe(true);
  });

  it('reads a success body from data', async () => {
    stubFetch(200, { data: { adjusted: true, declaredBytes: 1, measuredBytes: 10 } });
    const outcome = await verifyUploadedDocument('doc-1');
    expect(outcome.adjusted).toBe(true);
    expect(outcome.measuredBytes).toBe(10);
    expect(outcome.removed).toBe(false);
    expect(outcome.error).toBeUndefined();
  });

  it('reads a canonical 502 as a failure with its message', async () => {
    stubFetch(502, { ok: false, error: { code: 'STORAGE_MEASURE_FAILED', message: 'HEAD refused', details: { measured: false } } });
    const outcome = await verifyUploadedDocument('doc-1');
    expect(outcome.status).toBe(502);
    expect(outcome.error).toBe('HEAD refused');
    expect(outcome.removed).toBe(false);
  });
});
