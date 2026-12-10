import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SsrfBlockedError } from '@/lib/security/ssrf';

const safeFetchMock = vi.hoisted(() => vi.fn());
const withTenantContextMock = vi.hoisted(() => vi.fn());
const setMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn(() => ({ set: setMock })));
const selectMock = vi.hoisted(() => vi.fn());
const loggerWarnMock = vi.hoisted(() => vi.fn());

vi.mock('@/drizzle/schema', () => ({
  integrations: { id: 'id', tenantId: 'tenant_id' },
}));

vi.mock('@/drizzle/schema/support', () => ({
  webhookQueue: {
    id: 'id',
    tenantId: 'tenant_id',
    webhookId: 'webhook_id',
    url: 'url',
    headers: 'headers',
    payload: 'payload',
    status: 'status',
    attempt: 'attempt',
  },
}));

vi.mock('@/lib/db/rls', () => ({
  NO_USER_SENTINEL: '00000000-0000-0000-0000-000000000000',
  withTenantContext: withTenantContextMock,
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: loggerWarnMock, error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/security/ssrf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/ssrf')>();
  return { ...actual, safeFetch: safeFetchMock };
});

vi.mock('@/lib/webhooks', () => ({
  getRetryDelay: () => 300_000,
  MAX_RETRIES: 5,
}));

const { processQueuedWebhookDelivery } = await import('@/lib/webhooks/queued-delivery');

const delivery = {
  id: 'delivery-1',
  tenantId: 'tenant-1',
  webhookId: 'hook-1',
  url: 'https://example.com/hook',
  method: 'POST',
  headers: { 'X-NuCRM-Event': 'contact.created' },
  payload: { event: 'contact.created', data: { id: '1' } },
  status: 'pending',
  attempt: 0,
};

let setValues: Record<string, unknown>[];

beforeEach(() => {
  vi.clearAllMocks();
  setValues = [];
  setMock.mockImplementation((values: Record<string, unknown>) => ({
    where: vi.fn(async () => {
      setValues.push(values);
      return [];
    }),
  }));
  updateMock.mockReturnValue({ set: setMock });
  selectMock.mockReturnValue({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => [delivery]),
      })),
    })),
  });
  withTenantContextMock.mockImplementation(async (
    _tenantId: string,
    _userId: string,
    fn: (tx: { select: typeof selectMock; update: typeof updateMock }) => Promise<unknown>,
  ) => fn({ select: selectMock, update: updateMock }));
});

describe('webhook_queue BullMQ worker (#4060)', () => {
  it('delivers the exact serialized payload and records delivered + lastUsedAt in one transaction', async () => {
    safeFetchMock.mockResolvedValue({ ok: true, status: 201 });
    const serializedPayload = '{"original":true}';

    await expect(processQueuedWebhookDelivery('delivery-1', 'tenant-1', serializedPayload)).resolves.toBe(true);

    expect(safeFetchMock).toHaveBeenCalledWith(
      'https://example.com/hook',
      expect.objectContaining({
        method: 'POST',
        body: serializedPayload,
        headers: expect.objectContaining({ 'Content-Type': 'application/json', 'X-NuCRM-Event': 'contact.created' }),
      }),
    );
    expect(withTenantContextMock).toHaveBeenCalledWith('tenant-1', '00000000-0000-0000-0000-000000000000', expect.any(Function));
    expect(setValues[0]).toMatchObject({ status: 'delivered', responseStatus: 201 });
    expect(setValues[1]).toMatchObject({ lastUsedAt: expect.any(Date) });
  });

  it('records failed response details, attempt=1 and retry timing', async () => {
    safeFetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      text: vi.fn(async () => 'x'.repeat(1_100)),
    });

    await expect(processQueuedWebhookDelivery('delivery-1', 'tenant-1')).resolves.toBe(false);

    expect(setValues[0]).toMatchObject({
      status: 'failed',
      responseStatus: 503,
      attempt: 1,
      failedAt: expect.any(Date),
      nextRetryAt: expect.any(Date),
    });
    expect(setValues[0]!['responseBody']).toHaveLength(1_000);
    expect(safeFetchMock).toHaveBeenCalledWith(
      'https://example.com/hook',
      expect.objectContaining({ body: JSON.stringify(delivery.payload) }),
    );
  });

  it('records SSRF blocking as terminal dead_letter', async () => {
    safeFetchMock.mockRejectedValue(new SsrfBlockedError('private address'));

    await expect(processQueuedWebhookDelivery('delivery-1', 'tenant-1')).resolves.toBe(false);

    expect(setValues[0]).toMatchObject({
      status: 'dead_letter',
      errorMessage: 'Blocked by SSRF protection: private address',
      attempt: 1,
      nextRetryAt: null,
    });
  });
});
