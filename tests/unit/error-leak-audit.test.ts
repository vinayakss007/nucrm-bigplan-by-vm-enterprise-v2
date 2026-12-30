/**
 * M1/M2 (API audit): routes that returned raw error text to clients, and the
 * public booking handlers that had no error handling at all.
 *
 * - tenant/services GET returned `detail: error.message` (drizzle's
 *   `Failed query: <SQL>`).
 * - tenant/trash bulk restore and tenant/next-actions returned per-item
 *   `err.message`.
 * - the integration and webhook "Send test" routes returned the outbound
 *   connect error, which names internal hosts and addresses.
 * - public/booking/[slug] and its availability route answered bad JSON and DB
 *   errors with a bare Next 500.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import {
  outboundErrorMessage,
  OUTBOUND_BLOCKED_MESSAGE,
  OUTBOUND_FAILED_MESSAGE,
  OUTBOUND_TIMEOUT_MESSAGE,
} from '@/lib/security/outbound-error';

const SQL_LEAK = 'Failed query: select "id", "tenant_id" from "services" where "tenant_id" = $1 params: t-secret';

const H = vi.hoisted(() => ({
  createBooking: vi.fn(),
  getPublicBookingLink: vi.fn(),
  getAvailability: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/booking/create', () => ({ createBooking: H.createBooking }));
vi.mock('@/lib/booking/service', () => ({
  getPublicBookingLink: H.getPublicBookingLink,
  getAvailability: H.getAvailability,
}));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn(async () => undefined) }));

const params = { params: Promise.resolve({ slug: 'demo-slug' }) };
const bookingPost = (raw: string) =>
  new NextRequest('http://localhost/api/public/booking/demo-slug', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw,
  });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('public booking routes handle errors (M2)', () => {
  it('answers malformed JSON with 400, not a bare 500', async () => {
    const { POST } = await import('@/app/api/public/booking/[slug]/route');
    const res = await POST(bookingPost('{not json'), params);
    expect(res.status).toBe(400);
    expect(H.createBooking).not.toHaveBeenCalled();
  });

  it('maps a database failure in createBooking to a 500 body without the driver text', async () => {
    H.createBooking.mockRejectedValueOnce(new Error(SQL_LEAK));
    const { POST } = await import('@/app/api/public/booking/[slug]/route');
    const res = await POST(
      bookingPost(JSON.stringify({ guest_name: 'G', guest_email: 'g@example.com', start_time: '2027-01-05T10:00:00.000Z' })),
      params,
    );
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('Failed query');
  });

  it('maps a failure in the GET link lookup', async () => {
    H.getPublicBookingLink.mockRejectedValueOnce(new Error(SQL_LEAK));
    const { GET } = await import('@/app/api/public/booking/[slug]/route');
    const res = await GET(new NextRequest('http://localhost/api/public/booking/demo-slug'), params);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('Failed query');
  });

  it('maps a failure in availability', async () => {
    H.getAvailability.mockRejectedValueOnce(new Error(SQL_LEAK));
    const { GET } = await import('@/app/api/public/booking/[slug]/availability/route');
    const res = await GET(new NextRequest('http://localhost/api/public/booking/demo-slug/availability'), params);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('Failed query');
  });
});

describe('outbound test-delivery errors are classified (M1)', () => {
  const named = (name: string, message: string) => Object.assign(new Error(message), { name });

  it('hides SSRF reasons, connect errors and DNS names behind fixed messages', () => {
    expect(outboundErrorMessage(named('SsrfBlockedError', 'Outbound request blocked: host "db.internal" resolves to a private network')))
      .toBe(OUTBOUND_BLOCKED_MESSAGE);
    expect(outboundErrorMessage(named('TimeoutError', 'The operation was aborted due to timeout'))).toBe(OUTBOUND_TIMEOUT_MESSAGE);
    expect(outboundErrorMessage(new Error('connect ECONNREFUSED 10.0.3.7:443'))).toBe(OUTBOUND_FAILED_MESSAGE);
    expect(outboundErrorMessage('weird')).toBe(OUTBOUND_FAILED_MESSAGE);
  });
});

describe('no route returns raw error text from these catch blocks (M1)', () => {
  const read = (p: string) => readFileSync(p, 'utf8');

  it.each([
    'app/api/tenant/services/route.ts',
    'app/api/tenant/trash/route.ts',
    'app/api/tenant/next-actions/route.ts',
    'app/api/tenant/integrations/test/route.ts',
    'app/api/tenant/webhooks/[id]/test/route.ts',
  ])('%s does not put err.message in a response', (file) => {
    const src = read(file);
    expect(src).not.toMatch(/(?:detail|error|message|errorMessage)\s*[:=]\s*(?:err|error|e)\s+instanceof\s+Error\s*\?\s*(?:err|error|e)\.message/);
  });
});
