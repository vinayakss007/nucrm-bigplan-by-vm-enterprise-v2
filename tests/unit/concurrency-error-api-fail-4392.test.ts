import { describe, expect, it } from 'vitest';

import { apiFail } from '@/lib/api/api-envelope';
import { ConcurrencyError, InvalidExpectedUpdatedAtError } from '@/lib/concurrency';
import { handleError } from '@/lib/errors';

describe('ConcurrencyError API failure mapping (#4392)', () => {
  it('returns HTTP 409 with apiFail instead of silently accepting a lost update', async () => {
    const response = handleError(new ConcurrencyError('Contact'));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body).toEqual(apiFail('CONCURRENCY_CONFLICT', 'Contact was modified by another request. Please refresh and try again.'));
  });

  it('returns HTTP 400 when expectedUpdatedAt is invalid', async () => {
    const error = new InvalidExpectedUpdatedAtError();
    const response = handleError(error);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual(apiFail('INVALID_EXPECTED_UPDATED_AT', error.message));
  });
});
