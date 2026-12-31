/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { supportTickets, contacts, tenants } from '@/drizzle/schema';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { uuidIdSchemaWith } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { checkRateLimit } from '@/lib/rate-limit';
import { resolvePortalIdentity, resolvePortalContact } from '@/lib/portal-auth';
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { PUBLIC_TICKET_COLUMNS } from '@/lib/public-ticket-projection';
import { logError } from '@/lib/errors-server';
import { PUBLIC_SUBMISSION_KEY, buildConfirmToken, newSubmission, unverifiedPriority } from '@/lib/public-ticket-confirmation';
import { sendTicketConfirmationEmail } from '@/lib/public-ticket-confirmation-email';

const publicTicketSchema = z.object({
  email: z.string().email('Valid email is required'),
  subject: z.string().min(1, 'Subject is required').max(300),
  body: z.string().max(10000).optional().default(''),
  category: z.string().max(100).optional().default('general'),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional().default('medium'),
  // Tenant context for ANONYMOUS embeds (#1982). A bare email lookup can match
  // a contact in another tenant, filing the ticket under the wrong workspace. A
  // logged-in portal caller (session cookie / x-portal-token) never needs this —
  // the tenant is derived from their server-validated identity and any body
  // value is ignored.
  tenant_id: uuidIdSchemaWith('tenant_id is required').optional(),
});

/**
 * Public ticket list — the httpOnly portal session cookie, or an
 * `x-portal-token` holding a `portal_clients` access token (both read by
 * `resolvePortalIdentity()`; portal UI sends the cookie automatically).
 *
 * The per-ticket `support_tickets.portal_token` branch that used to sit here is
 * gone (#2444): it resolved one ticket's credential to that contact's *whole*
 * ticket history (#2378's deliberate broadening), it was never delivered to
 * anyone since #2440 stopped echoing it, and nothing could revoke it. What
 * remains is the credential this product does have a lifecycle for.
 *
 * The old x-portal-email header auth was spoofable and has been removed.
 */
export async function GET(request: NextRequest) {
  try {
    const limited = await checkRateLimit(request, { action: 'public-tickets-list', max: 30, windowMinutes: 1 });
    if (limited) return limited;

    // The only authority left on this surface (#2444): `resolvePortalIdentity()`
    // accepts the httpOnly portal session cookie or an `x-portal-token` that is a
    // `portal_clients` access token — one family, one header, so the overload #2444
    // documented is gone with the branch above it. Identity is server-validated, and
    // the contact lookup is scoped to (email, tenantId) — no cross-tenant mixing.
    const identity = await resolvePortalIdentity(request);
    if (!identity) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    // #2446: `contacts` and `support_tickets` are both policy-bound, so the
    // contact lookup and the list have to share one tenant-scoped transaction —
    // a bare `db.*` here would run on the pool connection and read as nobody.
    // #2438 is the reason `!contact` still answers `{ data: [] }` rather than
    // throwing: with the context established, an empty list really does mean the
    // customer has no tickets.
    const data = await withTenantContext(identity.tenantId, NO_USER_SENTINEL, async (tx) => {
      const contact = await resolvePortalContact(identity, tx);
      if (!contact) return [];
      // #2443: the same named projection the detail handler uses, so a customer's
      // list and their ticket page cannot disagree about the shape of a ticket.
      return tx.select(PUBLIC_TICKET_COLUMNS)
        .from(supportTickets)
        .where(and(
          eq(supportTickets.tenantId, contact.tenantId),
          eq(supportTickets.contactId, contact.id),
          isNull(supportTickets.deletedAt),
        ))
        .orderBy(desc(supportTickets.createdAt))
        .limit(50);
    });

    return NextResponse.json({ data });
  } catch (err) {
    // #2825: `200 { data: [] }` for ANY throw made a failed read indistinguishable
    // from a customer with no tickets — the #2439 fix on public/invoices, missed
    // here. The `!contact` exit above is the only honest empty list.
    void logError({
      error: err,
      context: 'public/tickets',
      level: 'warning',
      requestUrl: request.url,
      requestMethod: 'GET',
    });
    return NextResponse.json({ error: 'Failed to load tickets' }, { status: 500 });
  }
}

/**
 * Public ticket creation.
 *
 * A logged-in portal caller (session cookie / x-portal-token) files under their
 * own contact, in their own workspace, and gets the ticket back (201).
 *
 * An anonymous caller (an embed passing `tenant_id`) gets 202 and the same body
 * whatever address it names (finder3 #12). The handler never reads `contacts` on
 * that path, so neither the answer nor its timing says whether the address is a
 * customer. The ticket is filed with no contact, marked unverified, and a
 * confirmation link is mailed to the address; confirming it
 * (POST /api/public/tickets/confirm) attaches the ticket to the matching contact.
 * See lib/public-ticket-confirmation.ts.
 *
 * The response is the new ticket only, in the columns named on the insert below
 * (#2440). Since #2444 nothing is minted for the portal: there is no portal
 * credential in this response to leak.
 */
const ANONYMOUS_ACCEPTED = {
  data: { status: 'pending_confirmation' },
  message: 'Thanks. If this address can receive email, we have sent it a link to confirm the request.',
} as const;

export async function POST(request: NextRequest) {
  try {
    const limited = await checkRateLimit(request, { action: 'public-tickets-create', max: 10, windowMinutes: 1 });
    if (limited) return limited;

    const raw = await readJsonBody(request);
    const parsed = validateBody(publicTicketSchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { email, subject, body, category, priority } = parsed.data;

    // Logged-in portal caller: tenant+email come from the server-validated
    // identity — body values can't spoof another workspace (#1982).
    const identity = await resolvePortalIdentity(request);
    if (identity) {
      return fileForPortalCustomer(identity.tenantId, identity.email, { subject, body, category, priority });
    }

    const tenantId = parsed.data.tenant_id;
    if (!tenantId) {
      return NextResponse.json({ error: 'tenant_id is required' }, { status: 400 });
    }

    // Per-workspace and per-address budgets on top of the per-IP one above: each
    // accepted call mails a stranger and adds a row to the workspace's queue, so
    // a botnet must not be able to flood either. Neither key depends on whether
    // the address is a contact.
    const perWorkspace = await checkRateLimit(request, {
      action: 'public-tickets-create-workspace', max: 30, windowMinutes: 60, scopeKey: tenantId,
    });
    if (perWorkspace) return perWorkspace;
    const perAddress = await checkRateLimit(request, {
      action: 'public-tickets-create-address', max: 3, windowMinutes: 60, scopeKey: `${tenantId}:${email.trim().toLowerCase()}`,
    });
    if (perAddress) return perAddress;

    const { secret, meta } = newSubmission(email, priority);
    const filed = await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => {
      const tenant = await tx.query.tenants.findFirst({
        where: and(eq(tenants.id, tenantId), isNull(tenants.deletedAt)),
        columns: { name: true },
      });
      if (!tenant) return null;
      const [row] = await tx.insert(supportTickets).values({
        tenantId,
        contactId: null,
        subject,
        body,
        category,
        priority: unverifiedPriority(priority),
        status: 'open',
        metadata: { [PUBLIC_SUBMISSION_KEY]: meta },
      }).returning({ id: supportTickets.id });
      return row ? { id: row.id, workspace: tenant.name } : null;
    });

    if (filed) {
      await sendTicketConfirmationEmail({
        to: meta.email,
        workspace: filed.workspace,
        subject,
        token: buildConfirmToken(tenantId, filed.id, secret),
      });
    }

    return NextResponse.json(ANONYMOUS_ACCEPTED, { status: 202 });
  } catch (err) {
    return apiError(err);
  }
}

/** The signed-in portal customer's path: file under their own contact (#1982, #2446). */
async function fileForPortalCustomer(
  scopedTenantId: string,
  lookupEmail: string,
  fields: { subject: string; body: string; category: string; priority: string },
) {
  const { subject, body, category, priority } = fields;
  // #2446: the contact read and the insert are one tenant-scoped transaction,
  // in the workspace the server-validated identity names. `contact.tenantId`,
  // which is what the insert stamps, is read out of the row that lookup returned.
  const ticket = await withTenantContext(scopedTenantId, NO_USER_SENTINEL, async (tx) => {
    // ALWAYS scoped to (tenantId, email) (#1982), and never to a tombstoned
    // contact (#2382): deleting the customer ends their portal access.
    const contact = await tx.query.contacts.findFirst({
      where: and(
        eq(contacts.tenantId, scopedTenantId),
        eq(contacts.email, lookupEmail),
        isNull(contacts.deletedAt),
      ),
      // #2457: only `id` and `tenantId` are read below, both to scope the insert.
      columns: { id: true, tenantId: true },
    });

    if (!contact) return null;

    // #2444: no token is minted here any more. #2440: the column list below is
    // written out so `.returning()` never ships the whole row (including the
    // retired `portal_token` values on pre-#2442 rows).
    const [row] = await tx.insert(supportTickets).values({
      tenantId: contact.tenantId,
      contactId: contact.id,
      subject,
      body,
      category,
      priority,
      status: 'open',
    }).returning({
      id: supportTickets.id,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      category: supportTickets.category,
      createdAt: supportTickets.createdAt,
    });

    return row;
  });

  // A signed-in customer whose contact was deleted: their session names a
  // contact that no longer exists. This reveals nothing they do not already know.
  if (!ticket) return NextResponse.json({ error: 'No account found with this email' }, { status: 404 });

  return NextResponse.json({ data: ticket }, { status: 201 });
}
