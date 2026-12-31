/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { createSigningRequest } from '@/lib/esignature';
import { emailSignerLinks } from '@/lib/esignature-invite-email';
import { db } from '@/drizzle/db';
import { signingRequests } from '@/drizzle/schema/esignature';
import { eq, and, desc, type SQL } from 'drizzle-orm';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { esignatureCreateBodySchema } from '@/lib/api/schemas/api-b-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { stripTenantId, stripTenantIdMany } from '@/lib/api/strip-tenant-id';
import { redactSigningRequest, canResendSigning, signerLinkUrl, SENT_BY_KEY } from '@/lib/esignature-redact';

/**
 * GET /api/tenant/esignature
 * List signing requests for the tenant.
 * Module-gated to 'sales-quotes'.
 */
export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.view');
    if (deny) return deny;

    const gate = await requireModule(ctx.tenantId, 'sales-quotes', ctx.isSuperAdmin);
    if (gate) return gate;

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });

 
 
    const filters: SQL[] = [eq(signingRequests.tenantId, ctx.tenantId)];
    if (status) {
      filters.push(eq(signingRequests.status, status));
    }

    const rows = await db.select()
      .from(signingRequests)
      .where(and(...filters))
      .orderBy(desc(signingRequests.createdAt))
      .limit(limit)
      .offset(offset);

    // Signer tokens are the signing credential: a contracts.view user (viewer,
    // sales_rep) must never receive them. Each signer gets a status instead, and
    // `canResend` tells the UI whether this user may have the links re-mailed.
    const data = rows.map((row) => ({ ...redactSigningRequest(row), canResend: canResendSigning(ctx, row) }));

    return NextResponse.json({ data: stripTenantIdMany(data), total: data.length });
 
 
  } catch (err) {
    return apiError(err);
  }
});

/**
 * POST /api/tenant/esignature
 * Create a new signing request.
 * Module-gated to 'sales-quotes'.
 */
export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'esignature', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.sign');
    if (deny) return deny;

    const gate = await requireModule(ctx.tenantId, 'sales-quotes', ctx.isSuperAdmin);
    if (gate) return gate;

    const parsed = validateBody(esignatureCreateBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const body = parsed.data;
    const { documentId, signers } = body;
    const selectedProvider = body.provider || 'internal';

    const created = await createSigningRequest({
      documentId,
      signers,
      provider: selectedProvider,
      tenantId: ctx.tenantId,
      // `sent_by` is set last so a client-supplied key cannot claim another sender;
      // it decides who may resend the links later.
      metadata: { ...(body.metadata || {}), [SENT_BY_KEY]: ctx.userId },
    });

    // #1613: the built-in provider's signers sign at /p/sign/<token>. The links go
    // to the signers by email only. They are never returned: the token is the
    // signing credential, and whoever holds it can sign as the customer. Only its
    // SHA-256 digest is stored (0168), so this is the one place the raw token exists.
    const signerLinks = created.provider === 'internal'
      ? created.signerTokens.map((s) => ({ email: s.email, name: s.name, url: signerLinkUrl(s.token) }))
      : [];

    // The request is recorded as 'sent'; make that true by emailing each signer. Best-effort:
    // `notEmailed` lists the signers whose mail failed, for a resend from the list.
    const emailed = await emailSignerLinks(ctx.tenantId, documentId, signerLinks);
    const notEmailed = signerLinks.map((l) => l.email).filter((e) => !emailed.includes(e));

    const { signerTokens: _signerTokens, ...createdRow } = created;
    const request = { ...redactSigningRequest(createdRow), canResend: canResendSigning(ctx, createdRow) };
    return NextResponse.json({ data: stripTenantId(request as unknown as Record<string, unknown>), emailed, notEmailed }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});
