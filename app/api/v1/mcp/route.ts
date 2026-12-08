/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { apiFail, apiOk } from '@/lib/api/api-envelope';
import { withApiRoute } from '@/lib/api/with-api-route';
import { requireAuth } from '@/lib/auth/middleware';
import { logError } from '@/lib/errors-server';
import { handleMcpHttpRequest, MCP_TOOL_CATALOG } from '@/lib/mcp/server';
import { requireModule } from '@/lib/modules/gate';
import { limiters } from '@/lib/rate-limit';

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const accept = request.headers.get('accept') ?? '';
    if (accept.includes('text/event-stream')) {
      return NextResponse.json(
        apiFail('METHOD_NOT_ALLOWED', 'Stateless MCP server does not open SSE streams on GET; use POST /api/v1/mcp.'),
        { status: 405 },
      );
    }

    const moduleBlocked = await requireModule(ctx.tenantId, 'mcp-server', ctx.isSuperAdmin);
    return NextResponse.json(
      apiOk({
        endpoint: '/api/v1/mcp',
        transport: 'streamable-http',
        module: 'mcp-server',
        moduleEnabled: moduleBlocked === null,
        tools: MCP_TOOL_CATALOG,
      }),
    );
  } catch (err) {
    await logError({ error: err, context: 'v1/mcp GET', requestMethod: 'GET' });
    return apiError(err);
  }
});

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const moduleBlocked = await requireModule(ctx.tenantId, 'mcp-server', ctx.isSuperAdmin);
    if (moduleBlocked) {
      return NextResponse.json(
        apiFail(
          'MODULE_DISABLED',
          "Module 'mcp-server' is not enabled for your workspace. Enable it in Modules.",
        ),
        { status: 403 },
      );
    }

    const rateCheck = await limiters.api.check(`mcp:${ctx.tenantId}`);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        apiFail('RATE_LIMITED', 'MCP rate limit exceeded. Try again shortly.'),
        { status: 429, headers: { 'Retry-After': String(rateCheck.reset) } },
      );
    }

    return await handleMcpHttpRequest(request, ctx);
  } catch (err) {
    await logError({ error: err, context: 'v1/mcp POST', requestMethod: 'POST' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (request: NextRequest) => {
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  return NextResponse.json(
    apiFail('METHOD_NOT_ALLOWED', 'Stateless MCP server has no session state to terminate.'),
    { status: 405 },
  );
});
