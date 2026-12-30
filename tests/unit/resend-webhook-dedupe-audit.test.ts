/**
 * API audit: Resend (Svix) webhooks were not deduplicated, unlike Stripe and
 * Razorpay. Svix retries a delivery with the same svix-id, so a replayed soft
 * bounce counted twice toward the DNC threshold and a replayed reply was
 * applied twice. The handler now claims the svix-id in the provider ledger
 * (lib/webhooks/idempotency) before any write.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'crypto';
import type { NextRequest } from 'next/server';

const SECRET_BYTES = Buffer.from('resend-dedupe-test-secret-32-bytes!!');
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

const H = vi.hoisted(() => ({
  claim: vi.fn(async () => true),
  complete: vi.fn(async () => undefined),
  release: vi.fn(async () => undefined),
  softBounce: vi.fn(async () => undefined),
  hardBounce: vi.fn(async () => undefined),
  reply: vi.fn(async () => undefined),
  scope: vi.fn(async () => ({ kind: 'tenant', tenantId: 't1' })),
}));

vi.mock('@/lib/db/request-connection', () => ({
  withPinnedConnection: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  getPinnedClient: () => undefined,
}));
vi.mock('@/lib/webhooks/idempotency', () => ({
  claimWebhookEvent: H.claim,
  completeWebhookEvent: H.complete,
  releaseWebhookEvent: H.release,
}));
vi.mock('@/lib/email/resend-event-handlers', () => ({
  handleSoftBounce: H.softBounce,
  handleHardBounce: H.hardBounce,
  handleReply: H.reply,
}));
vi.mock('@/lib/email/webhook-scope', () => ({ attributeResendEvent: H.scope }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

function signed(body: object, svixId = 'msg_2abc'): NextRequest {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', SECRET_BYTES).update(`${svixId}.${ts}.${raw}`).digest('base64');
  return new Request('http://localhost/api/webhooks/resend', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'svix-id': svixId, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` },
    body: raw,
  }) as unknown as NextRequest;
}

const softBounce = {
  type: 'email.bounced',
  data: { to: ['person@example.com'], bounce_type: 'soft', email_id: 'em_1', created_at: new Date().toISOString() },
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  H.claim.mockResolvedValue(true);
  H.scope.mockResolvedValue({ kind: 'tenant', tenantId: 't1' });
});
afterEach(() => {
  delete process.env.RESEND_WEBHOOK_SECRET;
});

describe('Resend webhook deduplication', () => {
  it('claims the svix-id in the provider ledger before writing, then completes it', async () => {
    const { POST } = await import('@/app/api/webhooks/resend/route');
    const res = await POST(signed(softBounce));
    expect(res.status).toBe(200);
    expect(H.claim).toHaveBeenCalledWith(expect.objectContaining({ provider: 'resend', eventId: 'msg_2abc', eventType: 'email.bounced' }));
    expect(H.softBounce).toHaveBeenCalledTimes(1);
    expect(H.claim.mock.invocationCallOrder[0]).toBeLessThan(H.softBounce.mock.invocationCallOrder[0]!);
    expect(H.complete).toHaveBeenCalledWith('resend', 'msg_2abc');
  });

  it('skips a replayed delivery without writing anything', async () => {
    H.claim.mockResolvedValue(false);
    const { POST } = await import('@/app/api/webhooks/resend/route');
    const res = await POST(signed(softBounce));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, duplicate: true });
    expect(H.softBounce).not.toHaveBeenCalled();
    expect(H.complete).not.toHaveBeenCalled();
  });

  it('releases the claim and answers 500 when processing fails, so the retry is processed', async () => {
    H.reply.mockRejectedValueOnce(new Error('db blip'));
    const { POST } = await import('@/app/api/webhooks/resend/route');
    const res = await POST(signed({ type: 'email.replied', data: { to: ['person@example.com'], created_at: '' } }, 'msg_retry'));
    expect(res.status).toBe(500);
    expect(H.release).toHaveBeenCalledWith('resend', 'msg_retry');
    expect(H.complete).not.toHaveBeenCalled();
  });

  it('does not touch the ledger for events that write nothing', async () => {
    const { POST } = await import('@/app/api/webhooks/resend/route');
    const res = await POST(signed({ type: 'email.opened', data: { to: ['person@example.com'], created_at: '' } }));
    expect(res.status).toBe(200);
    expect(H.claim).not.toHaveBeenCalled();
  });

  it('does not claim an unattributed event, which is dropped before any write', async () => {
    H.scope.mockResolvedValue({ kind: 'unattributed', reason: 'no-match', candidates: 0 } as never);
    const { POST } = await import('@/app/api/webhooks/resend/route');
    await POST(signed(softBounce));
    expect(H.claim).not.toHaveBeenCalled();
    expect(H.softBounce).not.toHaveBeenCalled();
  });
});
