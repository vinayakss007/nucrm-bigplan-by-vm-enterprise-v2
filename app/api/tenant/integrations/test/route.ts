/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requirePerm, requireCsrf } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { safeFetch } from '@/lib/security/ssrf';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { logError } from '@/lib/errors-server';

/**
 * POST /api/tenant/integrations/test
 *
 * Sends one test payload to a webhook-style integration URL from the SERVER.
 * The settings modal used to POST the URL from the browser, so Slack, Zapier
 * and most customer endpoints failed the CORS preflight even when the URL was
 * perfectly valid. Server-side the request has no CORS, and safeFetch applies
 * the same SSRF policy as real webhook delivery.
 */
const testSchema = z.object({
  type: z.enum(['webhook', 'slack', 'zapier']),
  url: z.string().url().max(2000),
});

const PAYLOADS: Record<string, Record<string, unknown>> = {
  webhook: {
    event: 'contact.created',
    timestamp: new Date().toISOString(),
    data: { id: 'test-123', first_name: 'Test', last_name: 'Contact', email: 'test@example.com' },
  },
  slack: { text: 'NuCRM Slack integration test — this is working correctly!' },
  zapier: {
    event: 'test',
    contact: { name: 'Test Contact', email: 'test@example.com' },
    deal: { title: 'Test Deal', value: 1000 },
  },
};

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'settings.manage');
    if (deny) return deny;
    if (ctx.authMethod !== 'api_key') {
      const csrf = requireCsrf(request);
      if (csrf) return csrf;
    }

    const parsed = validateBody(testSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const { type, url } = parsed.data;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await safeFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-NuCRM-Test': 'true' },
        body: JSON.stringify(PAYLOADS[type] ?? { test: true, timestamp: new Date().toISOString() }),
        signal: controller.signal,
      });
      return NextResponse.json({ ok: res.ok, status: res.status });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    await logError({ error: err, context: 'tenant/integrations/test POST', requestMethod: 'POST' });
    if (err instanceof Error && /abort/i.test(err.name + err.message)) {
      return NextResponse.json(apiFail('TIMEOUT', 'The endpoint did not answer within 8s'), { status: 504 });
    }
    return NextResponse.json(
      apiFail('BAD_GATEWAY', err instanceof Error ? err.message : 'The test request failed'),
      { status: 502 },
    );
  }
});
