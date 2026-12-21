/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';

const cronPost = vi.fn(async (_req: Request) => NextResponse.json({ ok: true, status: 'healthy' }));

vi.mock('@/app/api/cron/backup-health/route', () => ({ POST: (req: Request) => cronPost(req) }));
vi.mock('@/app/api/cron/usage-snapshot/route', () => ({ POST: (req: Request) => cronPost(req) }));
vi.mock('@/app/api/cron/cleanup/route', () => ({ POST: (req: Request) => cronPost(req) }));
vi.mock('@/lib/api/with-api-route', () => ({ withApiRoute: (h: unknown) => h }));
vi.mock('@/lib/errors-server', () => ({ logError: vi.fn() }));

let authCtx: unknown;
vi.mock('@/lib/auth/middleware', () => ({ requireAuth: async () => authCtx }));

const { POST } = await import('@/app/api/superadmin/cron/route');

const req = (body: unknown) =>
  new Request('http://localhost/api/superadmin/cron', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as never;

describe('superadmin manual cron trigger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = process.env.CRON_SECRET || 'test-secret';
  });

  it('refuses a non-superadmin', async () => {
    authCtx = { tenantId: 't', userId: 'u', isSuperAdmin: false };
    const res = await POST(req({ job: 'backup-health' }));
    expect(res.status).toBe(403);
    expect(cronPost).not.toHaveBeenCalled();
  });

  it('refuses an unknown job', async () => {
    authCtx = { isSuperAdmin: true };
    const res = await POST(req({ job: 'nope' }));
    expect(res.status).toBe(400);
    expect(cronPost).not.toHaveBeenCalled();
  });

  it('runs the job with the server-held cron secret', async () => {
    authCtx = { isSuperAdmin: true };
    const res = await POST(req({ job: 'backup-health' }));
    expect(res.status).toBe(200);
    expect(cronPost).toHaveBeenCalledTimes(1);
    const cronReq = cronPost.mock.calls[0]![0] as unknown as Request;
    expect(cronReq.headers.get('x-cron-secret')).toBe(process.env.CRON_SECRET);
  });
});
