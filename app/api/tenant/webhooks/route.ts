/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiFail } from '@/lib/api/api-envelope';
import { apiError } from '@/lib/api-error';
import { requireAuth } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createWebhookSchema } from '@/lib/api/schemas';
import { db } from '@/drizzle/db';
import { integrations } from '@/drizzle/schema';
import { webhookQueue } from '@/drizzle/schema/support';
import { eq, and, desc, sql, isNull } from 'drizzle-orm';
import { randomBytes } from 'crypto';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { checkSaveTimeUrlSafety } from '@/lib/security/ssrf';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // finder4 #7: webhook target URLs are credentials (catch-hook URLs carry
    // tokens), and deliveries and dead letters carry payloads. Reads are admin-only,
    // like every write here.
    if (!ctx.isAdmin) return NextResponse.json(apiFail('FORBIDDEN', 'Admin required'), { status: 403 });

    const { searchParams } = new URL(req.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const isActive = searchParams.get('is_active');

    const filters = [
      eq(integrations.tenantId, ctx.tenantId),
      eq(integrations.type, 'webhook'),
      // #2390: DELETE tombstones the row, so without this the list kept showing
      // webhooks the tenant had removed — still reporting their delivered/failed
      // counts, and still PATCHable back to life.
      isNull(integrations.deletedAt)
    ];
    if (isActive !== null) {
      filters.push(eq(integrations.isActive, isActive === 'true'));
    }

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(integrations)
      .where(and(...filters));

    const data = await db
      .select({
        id: integrations.id,
        name: integrations.name,
        is_active: integrations.isActive,
        last_used_at: integrations.lastUsedAt,
        created_at: integrations.createdAt,
        url: sql<string>`${integrations.config}->>'url'`,
 
        events: sql<string[]>`${integrations.config}->'events'`,
        // Correlated subqueries reference `integrations.id` with a literal
        // qualified name: drizzle renders `${integrations.id}` unqualified
        // inside a `db.select`, where it would bind to `webhook_queue.id`,
        // comparing random UUIDs against random UUIDs (counts always 0).
        delivered_count: sql<number>`(SELECT count(*)::int FROM ${webhookQueue} WHERE webhook_id = integrations.id AND status = 'delivered')`,
        failed_count: sql<number>`(SELECT count(*)::int FROM ${webhookQueue} WHERE webhook_id = integrations.id AND status = 'failed')`
      })
      .from(integrations)
      .where(and(...filters))
      .orderBy(desc(integrations.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json({
      data,
      total: countResult?.count ?? 0,
      limit,
      offset,
    });
 
 
  } catch (err) { return apiError(err); }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await rateLimitMutating(req, 'webhooks', 'post');
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });
    
    const body = await readJsonBody(req);
    const validated = validateBody(createWebhookSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // #2276: tenant webhook target URLs are validated at SAVE time with the
    // shared SSRF host checks (absolute http(s) only, no credentials, no
    // loopback/private/link-local/metadata hosts). Delivery-time `safeFetch`
    // still re-validates (incl. DNS rebinding) before every request.
    const urlRejection = checkSaveTimeUrlSafety(v.url);
    if (urlRejection) {
      return NextResponse.json(
        { error: 'Validation failed', details: [{ field: 'url', message: urlRejection }] },
        { status: 400 }
      );
    }
    
    const signingSecret = randomBytes(24).toString('hex');
    const [row] = await db.insert(integrations).values({
      tenantId: ctx.tenantId!,
      userId: ctx.userId!,
      type: 'webhook',
      name: v.name ?? 'Webhook',
      config: { url: v.url, events: v.events, secret: signingSecret },
      isActive: v.is_active ?? true,
    }).returning({
      id: integrations.id,
      name: integrations.name,
      is_active: integrations.isActive,
      created_at: integrations.createdAt
    });

    return NextResponse.json({ 
      data: { ...row, signing_secret: signingSecret, note: 'Save this secret — shown once.' } 
    }, { status: 201 });
 
 
  } catch (err) { return apiError(err); }
});
