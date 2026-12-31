/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/esignature/[id]/resend
 * body: { email? }
 *
 * Re-mails the signing link to the signers of a built-in signing request who
 * have not signed or declined (or to the one named by `email`). Only the user
 * who sent the request, or an admin, may do this. The link is never returned:
 * its token is the signing credential (see lib/esignature-redact.ts).
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { requireModule } from '@/lib/modules/gate';
import { withTenantContext } from '@/lib/db/rls';
import { signingRequests } from '@/drizzle/schema/esignature';
import { documents } from '@/drizzle/schema/documents';
import { emailSignerLinks } from '@/lib/esignature-invite-email';
import { canResendSigning, signerLinkUrl, TERMINAL_SIGNING_STATUSES } from '@/lib/esignature-redact';
import type { Signer } from '@/lib/esignature';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { esignatureResendBodySchema } from '@/lib/api/schemas/esignature';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logAudit } from '@/lib/audit';

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'esignature', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'contracts.sign');
    if (deny) return deny;

    const gate = await requireModule(ctx.tenantId, 'sales-quotes', ctx.isSuperAdmin);
    if (gate) return gate;

    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json(apiFail('NOT_FOUND', 'Signing request not found'), { status: 404 });
    }
    const parsed = validateBody(esignatureResendBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const only = parsed.data.email?.toLowerCase();

    const found = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
      const [row] = await tx.select({
        id: signingRequests.id,
        documentId: signingRequests.documentId,
        provider: signingRequests.provider,
        status: signingRequests.status,
        signers: signingRequests.signers,
        metadata: signingRequests.metadata,
        documentDeletedAt: documents.deletedAt,
      })
        .from(signingRequests)
        .innerJoin(documents, eq(documents.id, signingRequests.documentId))
        .where(and(
          eq(signingRequests.id, id),
          eq(signingRequests.tenantId, ctx.tenantId),
          isNull(signingRequests.deletedAt),
        ))
        .limit(1);
      return row ?? null;
    });
    if (!found) return NextResponse.json(apiFail('NOT_FOUND', 'Signing request not found'), { status: 404 });

    if (found.provider !== 'internal') {
      return NextResponse.json(apiFail('EXTERNAL_PROVIDER', 'This request is handled by an external provider, which sends its own reminders'), { status: 409 });
    }
    if (TERMINAL_SIGNING_STATUSES.has(found.status) || found.documentDeletedAt) {
      return NextResponse.json(apiFail('REQUEST_CLOSED', `This request is ${found.documentDeletedAt ? 'for a deleted document' : found.status}, so there is nothing to resend`), { status: 409 });
    }
    if (!canResendSigning(ctx, found)) {
      return NextResponse.json(apiFail('FORBIDDEN', 'Only the sender of this request or an admin can resend its links'), { status: 403 });
    }

    const targets = ((found.signers as Signer[] | null) ?? [])
      .filter((s) => s.token && !s.signedAt && !s.declinedAt)
      .filter((s) => !only || s.email.toLowerCase() === only);
    if (targets.length === 0) {
      return NextResponse.json(apiFail('NO_PENDING_SIGNER', only ? 'That signer has already answered or is not on this request' : 'Every signer has already answered'), { status: 409 });
    }

    const emailed = await emailSignerLinks(
      ctx.tenantId,
      found.documentId,
      targets.map((s) => ({ email: s.email, name: s.name, url: signerLinkUrl(s.token as string) })),
    );
    const notEmailed = targets.map((s) => s.email).filter((e) => !emailed.includes(e));

    void logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'esignature.resend',
      entityType: 'signing_request',
      entityId: found.id,
      newData: { emailed, notEmailed },
    });

    return NextResponse.json({ data: { emailed, notEmailed } });
  } catch (err) {
    return apiError(err);
  }
});
