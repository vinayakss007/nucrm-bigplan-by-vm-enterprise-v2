/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';
import { superadminCronBodySchema } from '@/lib/api/schemas/api-a-1';

/**
 * POST /api/superadmin/cron  { job: 'backup-health' | 'usage-snapshot' }
 *
 * The Health page's manual buttons used to POST the cron URLs from the browser,
 * which cannot know CRON_SECRET, so every click answered 401 "secret_missing"
 * and wrote an error-log row. This route is the authenticated door for those
 * buttons: it checks superadmin, then invokes the same handler in-process with
 * the server-held secret.
 */
const JOBS = {
  'backup-health': () => import('@/app/api/cron/backup-health/route'),
  'usage-snapshot': () => import('@/app/api/cron/usage-snapshot/route'),
  'cleanup': () => import('@/app/api/cron/cleanup/route'),
} as const;

type JobName = keyof typeof JOBS;

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isSuperAdmin) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Super admin required'), { status: 403 });
    }

    const body: unknown = await request.json().catch(() => ({}));
    const parsed = superadminCronBodySchema.safeParse(body);
    if (!parsed.success) {
      const job = String((body as { job?: unknown } | null)?.job ?? '');
      return NextResponse.json(apiFail('VALIDATION_ERROR', `Unknown job: ${job}`), { status: 400 });
    }
    const { job } = parsed.data;

    const secret = process.env.CRON_SECRET;
    if (!secret) {
      return NextResponse.json(apiFail('INTERNAL_ERROR', 'CRON_SECRET is not configured'), { status: 500 });
    }

    const { POST: runJob } = await JOBS[job as JobName]();
    const cronRequest = new NextRequest(new URL(`/api/cron/${job}`, request.url), {
      method: 'POST',
      headers: { 'x-cron-secret': secret },
    });
    const response = await runJob(cronRequest, { params: Promise.resolve({}) });
    if (!response) {
      return NextResponse.json(apiFail('INTERNAL_ERROR', 'The job returned no response'), { status: 500 });
    }
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': response.headers.get('content-type') ?? 'application/json' },
    });
  } catch (err) {
    await logError({ error: err, context: 'superadmin/cron POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
