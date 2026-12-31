/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/sso/providers/[id]/verify-domain  { domain }
 *
 * finder3 #1: proves the workspace controls a domain it lists for SSO. The admin
 * publishes the TXT record shown in the provider's `domain_verification` list
 * (`_nucrm-sso-challenge.<domain>  "nucrm-sso-verification=<token>"`) and calls
 * this. Until then `/api/auth/sso/start` does not route the domain to this
 * provider, and the callback signs in only existing single-workspace members.
 *
 *  200 verified · 400 bad body / DNS record not found · 404 provider or domain
 *  · 409 another workspace already verified the domain
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/lib/auth/middleware';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiFail } from '@/lib/api/api-envelope';
import { isUuid } from '@/lib/id';
import { verifyProviderDomain } from '@/lib/auth/sso/domain-claim';

const verifyDomainSchema = z.object({
  domain: z.string().trim().toLowerCase().min(3).max(253).regex(/^[a-z0-9.-]+\.[a-z0-9-]+$/, 'domain must be a hostname'),
}).strict();

export const POST = withApiRoute(async (request: NextRequest,
  context: { params: Promise<{ id: string }> },) => {
  const limited = await rateLimitMutating(request, 'ssoProviders', 'post');
  if (limited) return limited;
  const ctx = await requireAuth(request);
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

  let body: unknown;
  try { body = await readJsonBody(request); } catch { return NextResponse.json(apiFail('BAD_REQUEST', 'Invalid JSON'), { status: 400 }); }
  const parsed = validateBody(verifyDomainSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  const result = await verifyProviderDomain({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    providerId: id,
    domain: parsed.data.domain,
  });

  switch (result.status) {
    case 'verified':
      return NextResponse.json({ data: { domain: result.domain, verified: true, verified_at: result.verified_at } });
    case 'not_found':
      return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });
    case 'not_claimed':
      return NextResponse.json(apiFail('NOT_FOUND', 'This provider does not list that domain'), { status: 404 });
    case 'taken':
      return NextResponse.json(apiFail('CONFLICT', 'Another workspace has already verified this domain for SSO'), { status: 409 });
    case 'dns_mismatch':
      return NextResponse.json(apiFail(
        'BAD_REQUEST',
        `TXT record not found. Add ${result.txt_host} with the value ${result.txt_value} and try again.`,
        { txt_host: result.txt_host, txt_value: result.txt_value },
      ), { status: 400 });
  }
});
