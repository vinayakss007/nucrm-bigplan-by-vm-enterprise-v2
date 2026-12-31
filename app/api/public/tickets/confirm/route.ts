/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/public/tickets/confirm
 * body: { token }
 *
 * Confirms an anonymous ticket from the link mailed to its address (finder3 #12,
 * lib/public-ticket-confirmation.ts). The holder of the link has shown they read
 * that mailbox, so only now is the ticket attached to the workspace's contact
 * with that address (if there is one) and given the priority that was asked for.
 *
 * A POST from the confirmation page, never a GET: mail scanners follow links,
 * and a confirmation they could trigger would prove nothing.
 */
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { apiFail } from '@/lib/api/api-envelope';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { checkRateLimit } from '@/lib/rate-limit';
import { requireCsrf } from '@/lib/auth/middleware';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { supportTickets, contacts } from '@/drizzle/schema';
import {
  PUBLIC_SUBMISSION_KEY,
  hashSecret,
  parseConfirmToken,
  secretMatches,
  type PublicSubmissionMeta,
} from '@/lib/public-ticket-confirmation';

const confirmSchema = z.object({ token: z.string().min(1).max(200) });

const INVALID = () => NextResponse.json(
  apiFail('INVALID_CONFIRMATION', 'This confirmation link is invalid, already used or expired'),
  { status: 404 },
);

export async function POST(request: NextRequest) {
  try {
    const limited = await checkRateLimit(request, { action: 'public-tickets-confirm', max: 20, windowMinutes: 5 });
    if (limited) return limited;
    // Anonymous, but only the confirmation page may post here: the root layout's
    // CsrfProvider gives that page the double-submit token, a cross-site form has none.
    const csrf = requireCsrf(request);
    if (csrf) return csrf;

    const parsed = validateBody(confirmSchema, await readJsonBody(request));
    if (parsed instanceof NextResponse) return parsed;
    const token = parseConfirmToken(parsed.data.token);
    if (!token) return INVALID();
    const { tenantId, ticketId, secret } = token;

    const confirmed = await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
      const [ticket] = await tx.select({ id: supportTickets.id, metadata: supportTickets.metadata })
        .from(supportTickets)
        .where(and(
          eq(supportTickets.id, ticketId),
          eq(supportTickets.tenantId, tenantId),
          isNull(supportTickets.deletedAt),
        ))
        .limit(1);
      const metadata = (ticket?.metadata ?? {}) as Record<string, unknown>;
      const submission = metadata[PUBLIC_SUBMISSION_KEY];
      if (!ticket || !secretMatches(submission, secret)) return false;
      const meta: PublicSubmissionMeta = submission;

      const [contact] = await tx.select({ id: contacts.id, companyId: contacts.companyId })
        .from(contacts)
        .where(and(
          eq(contacts.tenantId, tenantId),
          sql`lower(${contacts.email}) = ${meta.email}`,
          isNull(contacts.deletedAt),
        ))
        .limit(1);

      const verified: PublicSubmissionMeta = {
        email: meta.email,
        verified: true,
        requested_priority: meta.requested_priority,
        verified_at: new Date().toISOString(),
      };
      // The token hash in the WHERE makes a second (or concurrent) confirmation a no-op.
      const updated = await tx.update(supportTickets)
        .set({
          contactId: contact?.id ?? null,
          ...(contact?.companyId ? { companyId: contact.companyId } : {}),
          priority: meta.requested_priority,
          metadata: { ...metadata, [PUBLIC_SUBMISSION_KEY]: verified },
          updatedAt: new Date(),
        })
        .where(and(
          eq(supportTickets.id, ticketId),
          eq(supportTickets.tenantId, tenantId),
          sql`${supportTickets.metadata}->${PUBLIC_SUBMISSION_KEY}->>'token_hash' = ${hashSecret(secret)}`,
        ))
        .returning({ id: supportTickets.id });
      return updated.length > 0;
    });

    if (!confirmed) return INVALID();
    return NextResponse.json({ data: { confirmed: true } });
  } catch (err) {
    return apiError(err);
  }
}
