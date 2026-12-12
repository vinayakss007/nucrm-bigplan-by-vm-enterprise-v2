/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Email Open Tracking Pixel
 * GET /api/track/open?t=TRACKING_ID
 *
 * Returns a 1x1 transparent GIF and records the open event.
 * Embed in emails: <img src="https://yourapp.com/api/track/open?t=TRACKING_ID" width="1" height="1" />
 *
 * To generate tracking ID when sending email:
 *   const trackId = await createEmailTracking(tenantId, contactId, recipient, subject);
 *   Include in HTML: `<img src="${APP_URL}/api/track/open?t=${trackId}" ... />`
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { emailTracking, emailOpens, activities } from '@/drizzle/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { checkPublicRateLimit } from '@/lib/rate-limit-simple';
import { getClientIp } from '@/lib/client-ip';
import { withTenantContext, withTrackingLookupContext, NO_USER_SENTINEL } from '@/lib/db/rls';

// 1x1 transparent GIF
const PIXEL = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

export async function GET(req: NextRequest) {
  const trackId = new URL(req.url).searchParams.get('t');
  // Read the request-derived values now, while `req.headers` is live: the write
  // below runs in a detached promise after the pixel has already been returned,
  // and reading a consumed Request is not guaranteed to work.
  const clientIp = getClientIp(req);
  const userAgent = req.headers.get('user-agent');

  // #1143: this endpoint is public and unauthenticated. Without a limit, anyone
  // can hammer it to inflate open counts and log fake activities. Rate-limit the
  // DB write per IP, but ALWAYS return the pixel so legitimate email clients
  // (and any shared-NAT recipients) still render correctly — a suppressed write
  // just means one open is not double-counted, never a broken image.
  const rateLimited = await checkPublicRateLimit(req, { max: 60, windowMs: 60_000, prefix: 'track-open' });

  if (trackId && !rateLimited) {
    // Record open — fire and forget, never block
    Promise.resolve().then(async () => {
      try {
        // The tracking id in the query string is the only credential this
        // request carries, and resolving it is a read no tenant GUC can
        // satisfy — `email_tracking`'s policy compares tenant_id to
        // app.current_tenant, which a public route never sets. Hence the
        // narrow lookup context (0105). Keep it to this one row.
        const row = await withTrackingLookupContext((tx) =>
          tx.query.emailTracking.findFirst({
            where: and(eq(emailTracking.id, trackId), isNull(emailTracking.deletedAt)),
            columns: {
              id: true,
              contactId: true,
              tenantId: true,
              openCount: true
            }
          })
        );
        if (!row) return;

        // Both writes below are checked against app.current_tenant, so the
        // tenant the row named has to be the context they run in. Under the
        // bare pool they matched zero rows and inserted nothing — silently,
        // because RLS refuses without raising.
        await withTenantContext(row.tenantId, NO_USER_SENTINEL, async (tx) => {
          await tx.update(emailTracking)
            .set({
              openedAt: sql`COALESCE(${emailTracking.openedAt}, now())`,
              openCount: sql`${emailTracking.openCount} + 1`
            })
            .where(eq(emailTracking.id, trackId));

          // #2590: the aggregate openRow / recentOpens readers on the Email
          // Analytics page, and the "Opened" badge join in email/tracking, all
          // read email_opens. That table lost its only writer when #2526/#2568
          // retired the old track route, so every one of them has been
          // permanently empty since. Record one event row per open, keyed to the
          // same tenant and (DB-resolved) tracking row the counter above updates
          // — never to a value from the query string. emailId carries the
          // email_tracking id; campaign_id stays null because no campaigns table
          // exists to attribute to, so the per-campaign rollup is genuinely not
          // a source we can populate and is left for that feature's owner.
          await tx.insert(emailOpens).values({
            tenantId: row.tenantId,
            contactId: row.contactId,
            emailId: row.id,
            openedAt: new Date(),
            ipAddress: clientIp,
            userAgent,
          });

          // Log activity on first open only
          if (row.openCount === 0 && row.contactId) {
            await tx.insert(activities).values({
              tenantId: row.tenantId,
              contactId: row.contactId,
              eventType: 'email',
              description: 'Email opened',
              metadata: { tracking_id: trackId, event: 'open' },
              entityType: 'contact',
              entityId: row.contactId,
              action: 'email_open'
            });
          }
        });
      } catch (err) { 
        void logError({ error: err, context: 'track/open', level: 'warning' });
        /* never fail on tracking */ 
      }
    }).catch((err) => { void logError({ error: err, context: 'track/open unhandled', level: 'warning' }); });
  }

  return new NextResponse(PIXEL, {
    status: 200,
    headers: {
      'Content-Type':  'image/gif',
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma':        'no-cache',
    },
  });
}
