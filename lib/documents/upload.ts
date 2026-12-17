/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * #3408 — the presigned PUT is a failure boundary too.
 *
 * `POST /api/tenant/documents` hands the browser a presigned URL and the
 * browser writes the bytes straight to the object store. That PUT is a
 * `fetch` outside the app's JSON helpers: it answers an empty body (or an XML
 * error), so `fetchJsonSafe` cannot read it, and each uploader used to
 * re-implement the `res.ok` check by hand. This is the one shared contract for
 * that hop: `ok` only when the store accepted the bytes, otherwise `fail` with
 * the HTTP status and a message a screen can show.
 *
 * The result type is `Result`, not a bespoke shape, so
 * `scripts/check-result-consumed.mjs` also refuses a new caller that drops it.
 */

import { type Result, fail, ok } from '@/lib/result';

export interface PresignedPutFailure {
  /** HTTP status from the store, or 0 when the request never completed. */
  status: number;
  message: string;
}

export type PresignedPutResult = Result<{ status: number }, PresignedPutFailure>;

function messageForStatus(status: number): string {
  if (status === 401 || status === 403) return 'The upload link was refused or has expired.';
  if (status === 413) return 'The file is too large for the storage provider.';
  return `The file could not be stored (HTTP ${status}).`;
}

/**
 * PUT one file to a presigned URL.
 *
 * `signal` is optional on purpose: uploads are the one request class the
 * default fetch deadline exempts (a 100 MB file over a slow link is not a hung
 * request), so a caller that can be cancelled passes its own signal and the
 * rest keep the browser's own network timeout.
 */
export async function putToPresignedUrl(
  url: string,
  file: Blob,
  contentType: string,
  signal?: AbortSignal,
): Promise<PresignedPutResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': contentType },
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return fail({ status: 0, message: 'Upload cancelled.' });
    }
    return fail({ status: 0, message: 'Network error — the file could not be uploaded.' });
  }
  if (!res.ok) {
    return fail({ status: res.status, message: messageForStatus(res.status) });
  }
  return ok({ status: res.status });
}
