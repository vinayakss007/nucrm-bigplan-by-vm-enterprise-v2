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
 *
 * Only the SHA-256 digest of a signer token is stored (migration 0168), so the
 * old link cannot be re-mailed. A resend mints a NEW token for each target
 * signer, stores its digest in place of the old one, and mails the new link:
 * the previous link for that signer stops working.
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
import { generateSignerToken, hashSignerToken } from '@/lib/esignature-token';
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

    type Outcome =
      | { kind: 'not_found' }
      | { kind: 'external' }
      | { kind: 'closed'; reason: string }
      | { kind: 'forbidden' }
      | { kind: 'no_pending' }
      | { kind: 'ok'; id: string; documentId: string; links: { email: string; name: string; url: string }[] };

    // One transaction, row locked: the token rotation below is a read-modify-write
    // of the `signers` jsonb, and a concurrent sign/decline or second resend must
    // not be overwritten with a stale copy.
    const outcome = await withTenantContext(ctx.tenantId, ctx.userId, async (tx): Promise<Outcome> => {
      const [found] = await tx.select({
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
        .limit(1)
        .for('update', { of: signingRequests });
      if (!found) return { kind: 'not_found' };
      if (found.provider !== 'internal') return { kind: 'external' };
      if (TERMINAL_SIGNING_STATUSES.has(found.status) || found.documentDeletedAt) {
        return { kind: 'closed', reason: found.documentDeletedAt ? 'for a deleted document' : found.status };
      }
      if (!canResendSigning(ctx, found)) return { kind: 'forbidden' };

      const isTarget = (s: Signer) =>
        Boolean(s.tokenHash) && !s.signedAt && !s.declinedAt && (!only || s.email.toLowerCase() === only);
      const signers = (found.signers as Signer[] | null) ?? [];
      const links: { email: string; name: string; url: string }[] = [];
      const rotated = signers.map((s) => {
        if (!isTarget(s)) return s;
        const token = generateSignerToken();
        links.push({ email: s.email, name: s.name, url: signerLinkUrl(token) });
        return { ...s, tokenHash: hashSignerToken(token) };
      });
      if (links.length === 0) return { kind: 'no_pending' };

      await tx.update(signingRequests)
        .set({ signers: rotated })
        .where(and(eq(signingRequests.id, found.id), eq(signingRequests.tenantId, ctx.tenantId)));
      return { kind: 'ok', id: found.id, documentId: found.documentId, links };
    });

    if (outcome.kind === 'not_found') return NextResponse.json(apiFail('NOT_FOUND', 'Signing request not found'), { status: 404 });
    if (outcome.kind === 'external') {
      return NextResponse.json(apiFail('EXTERNAL_PROVIDER', 'This request is handled by an external provider, which sends its own reminders'), { status: 409 });
    }
    if (outcome.kind === 'closed') {
      return NextResponse.json(apiFail('REQUEST_CLOSED', `This request is ${outcome.reason}, so there is nothing to resend`), { status: 409 });
    }
    if (outcome.kind === 'forbidden') {
      return NextResponse.json(apiFail('FORBIDDEN', 'Only the sender of this request or an admin can resend its links'), { status: 403 });
    }
    if (outcome.kind === 'no_pending') {
      return NextResponse.json(apiFail('NO_PENDING_SIGNER', only ? 'That signer has already answered or is not on this request' : 'Every signer has already answered'), { status: 409 });
    }

    // Mailed after the commit, so a link never points at a token that was rolled back.
    const emailed = await emailSignerLinks(ctx.tenantId, outcome.documentId, outcome.links);
    const notEmailed = outcome.links.map((l) => l.email).filter((e) => !emailed.includes(e));

    void logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'esignature.resend',
      entityType: 'signing_request',
      entityId: outcome.id,
      newData: { emailed, notEmailed },
    });

    return NextResponse.json({ data: { emailed, notEmailed } });
  } catch (err) {
    return apiError(err);
  }
});
