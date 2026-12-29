import { describe, it, expect, vi, beforeEach } from 'vitest';

const logError = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/errors-server', () => ({ logError: (...a: unknown[]) => logError(...a) }));

import { recordRequestError } from '@/lib/request-error-log';

describe('recordRequestError', () => {
  beforeEach(() => logError.mockClear());

  it('writes an error_logs row with digest, route and no query string', async () => {
    const err = Object.assign(new Error('boom'), { digest: 'abc123' });
    await recordRequestError(
      err,
      { path: '/superadmin/tenants?token=secret', method: 'GET' },
      { routerKind: 'App Router', routePath: '/superadmin/tenants', routeType: 'render', renderSource: 'react-server-components' },
    );
    expect(logError).toHaveBeenCalledTimes(1);
    const arg = logError.mock.calls[0]![0];
    expect(arg.error).toBe(err);
    expect(arg.requestUrl).toBe('/superadmin/tenants');
    expect(arg.requestMethod).toBe('GET');
    expect(arg.context).toBe('request-error:render');
    expect(arg.metadata.digest).toBe('abc123');
    expect(arg.captureToSentry).toBe(false);
    expect(JSON.stringify(arg)).not.toContain('secret');
  });

  it('never throws when logging itself fails', async () => {
    logError.mockRejectedValueOnce(new Error('db down'));
    await expect(
      recordRequestError(new Error('x'), { path: '/a', method: 'POST' }, {}),
    ).resolves.toBeUndefined();
  });
});
