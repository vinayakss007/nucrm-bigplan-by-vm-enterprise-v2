/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/integrations/test
 *
 * The Connections modal used to POST its test payload straight from the
 * browser to the target URL. Slack, Zapier and most customer webhooks send no
 * CORS headers, so the request was blocked before it left the page and the
 * button reported a network error for a perfectly working endpoint. The call
 * is made here instead, through `safeFetch` (the same SSRF screen real
 * deliveries use), and the result is reported honestly.
 *
 * Body: { url: string, kind?: 'webhook' | 'slack' | 'zapier' }
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/lib/auth/middleware';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { safeFetch } from '@/lib/security/ssrf';
import { apiFail, apiOk } from '@/lib/api/api-envelope';
import { outboundErrorMessage } from '@/lib/security/outbound-error';
import { logError } from '@/lib/errors-server';

const testSchema = z.object({
  url: z.string().url().max(2048),
  kind: z.enum(['webhook', 'slack', 'zapier']).default('webhook'),
});

export const POST = withApiRoute(async (req: NextRequest) => {
  const limited = await rateLimitMutating(req, 'integrations', 'test');
  if (limited) return limited;

  const ctx = await requireAuth(req);
  if (ctx instanceof NextResponse) return ctx;
  const csrf = requireCsrf(req);
  if (csrf) return csrf;
  if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

  const parsed = validateBody(testSchema, await readJsonBody(req));
  if (parsed instanceof NextResponse) return parsed;
  const { url, kind } = parsed.data;

  // Slack incoming webhooks reject anything but their own message shape.
  const payload = kind === 'slack'
    ? { text: '✅ NuCRM Slack integration test — this is working correctly!' }
    : {
        event: 'integration.test',
        timestamp: new Date().toISOString(),
        tenant_id: ctx.tenantId,
        data: { message: 'This is a test delivery from NuCRM', kind },
      };

  const started = Date.now();
  try {
    const res = await safeFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'NuCRM-Integration-Test/1.0',
        'X-NuCRM-Test': 'true',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return NextResponse.json(
        apiFail('DELIVERY_REFUSED', `The endpoint answered HTTP ${res.status}`, { statusCode: res.status, duration: Date.now() - started }),
        { status: 502 },
      );
    }
    return NextResponse.json(apiOk({ statusCode: res.status, duration: Date.now() - started }));
  } catch (err) {
    // A blocked SSRF target, DNS failure or timeout: no delivery happened.
    // M1: the raw text names internal hosts and addresses; keep it in the log.
    void logError({ error: err, context: 'tenant/integrations/test delivery', level: 'warning', captureToSentry: false });
    return NextResponse.json(
      apiFail('DELIVERY_FAILED', outboundErrorMessage(err), { duration: Date.now() - started }),
      { status: 502 },
    );
  }
});
