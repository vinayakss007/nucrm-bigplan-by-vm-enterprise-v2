/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/calls/[id]/transcribe  — transcribe a recording + analyze it
 * GET  /api/tenant/calls/[id]/transcribe  — read the stored transcript/analysis
 *
 * Scoping matches the sibling call routes: tenant filter always, plus the
 * caller's own logs unless they hold `contacts.view_all` (#2717). POST is
 * permission-gated on `contacts.edit` and rate-limited in its own bucket
 * because each run is a paid provider call.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, can } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkRateLimit } from '@/lib/rate-limit';
import { logError } from '@/lib/errors-server';
import { apiFail, apiOk } from '@/lib/api/api-envelope';
import { getCallTranscription, transcribeCall, type PipelineErrorCode } from '@/lib/calls/transcription-pipeline';

const STATUS_BY_CODE: Record<PipelineErrorCode, number> = {
  not_found: 404,
  no_recording: 422,
  transcription_failed: 502,
};

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const limited = await checkRateLimit(req, { action: 'call_transcription', max: 10, windowMinutes: 10 });
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.edit');
    if (deny) return deny;

    const { id } = await params;
    const result = await transcribeCall({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      callId: id,
      canViewAll: can(ctx, 'contacts.view_all'),
    });

    if (!result.ok) {
      return NextResponse.json(
        apiFail(result.error.code, result.error.message, {
          retryable: result.error.retryable,
          ...(result.error.providerCode ? { provider_code: result.error.providerCode } : {}),
        }),
        { status: STATUS_BY_CODE[result.error.code] },
      );
    }

    return NextResponse.json(apiOk(result));
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/calls/[id]/transcribe POST' });
    return apiError(err);
  }
});

export const GET = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'contacts.view');
    if (deny) return deny;

    const { id } = await params;
    const stored = await getCallTranscription({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      callId: id,
      canViewAll: can(ctx, 'contacts.view_all'),
    });

    if (!stored) return NextResponse.json(apiFail('not_found', 'Call log not found'), { status: 404 });
    return NextResponse.json(apiOk(stored));
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/calls/[id]/transcribe GET' });
    return apiError(err);
  }
});
