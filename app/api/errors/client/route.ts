/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/lib/auth/middleware';
import { withApiRoute } from '@/lib/api/with-api-route';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { apiOk } from '@/lib/api/api-envelope';
import { checkRateLimit } from '@/lib/rate-limit';
import { logError } from '@/lib/errors-server';

/**
 * POST /api/errors/client — record an error caught by a client error boundary.
 *
 * Boundaries used to report to Sentry only, so with Sentry unconfigured a
 * crashed superadmin page left nothing on /superadmin/errors. Authenticated
 * (session + CSRF via the proxy), rate limited per user, and every field is
 * length-capped: this is user-controlled text that lands in `error_logs`.
 */
const bodySchema = z.object({
  message: z.string().trim().min(1).max(1000),
  stack: z.string().max(4000).optional(),
  context: z.string().trim().min(1).max(100),
  digest: z.string().max(100).optional(),
  path: z.string().max(500).optional(),
});

export const POST = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;

  const limited = await checkRateLimit(request, {
    action: 'client-error-report',
    max: 20,
    windowMinutes: 1,
    scopeKey: ctx.userId,
  });
  if (limited) return limited;

  const parsed = validateBody(bodySchema, await readJsonBody(request));
  if (parsed instanceof NextResponse) return parsed;
  const { message, stack, context, digest, path } = parsed.data;

  const error = new Error(message);
  error.name = 'ClientError';
  error.stack = stack ?? `ClientError: ${message}`;

  await logError({
    error,
    context: `client:${context}`,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    // Only the path: a query string can carry tokens and PII.
    requestUrl: path?.split('?')[0],
    captureToSentry: false,
    metadata: { source: 'client', digest },
  });

  return NextResponse.json(apiOk({ recorded: true }), { status: 201 });
});
