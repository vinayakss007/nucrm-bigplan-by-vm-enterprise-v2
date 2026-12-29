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
import { db } from '@/drizzle/db';
import { smsMessages } from '@/drizzle/schema/sms';
import { eq, and, desc, sql , type SQL} from 'drizzle-orm';
import { sendSMS, sendTemplateSMS } from '@/lib/sms';
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { stripTenantIdMany } from '@/lib/api/strip-tenant-id';

const sendSMSSchema = z.object({
  to: z.string().min(1),
  body: z.string().min(1).optional(),
  templateId: uuidIdSchema.optional(),
  variables: z.record(z.string(), z.string()).optional(),
  contactId: uuidIdSchema.optional(),
});

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const { searchParams } = new URL(req.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 50, maxLimit: 100 });
    const status = searchParams.get('status');

 
 
    const filters: SQL[] = [eq(smsMessages.tenantId, ctx.tenantId)];
    if (status) {
      filters.push(eq(smsMessages.status, status));
    }

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(smsMessages)
      .where(and(...filters));

    const data = await db.select()
      .from(smsMessages)
      .where(and(...filters))
      .orderBy(desc(smsMessages.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json({ data: stripTenantIdMany(data), total: countResult?.count ?? 0, limit, offset });
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'sms', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // Sending spends the tenant's SMS credentials — gate like whatsapp/send.
    const permErr = requirePerm(ctx, 'contacts.edit');
    if (permErr) return permErr;

    const moduleGate = await requireModule(ctx.tenantId, 'whatsapp-bot', ctx.isSuperAdmin);
    if (moduleGate) return moduleGate;

    const body = await readJsonBody(req);
    const validated = validateBody(sendSMSSchema, body);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;

    // Template-based or direct SMS
    if (v.templateId) {
      const result = await sendTemplateSMS({
        to: v.to,
        templateId: v.templateId,
        variables: v.variables || {},
        tenantId: ctx.tenantId,
        contactId: v.contactId,
      });
      return NextResponse.json({ data: result }, { status: result.success ? 201 : 400 });
    }

    if (!v.body) {
      return NextResponse.json({ error: 'Either body or templateId is required' }, { status: 400 });
    }

    const result = await sendSMS({
      to: v.to,
      body: v.body,
      tenantId: ctx.tenantId,
      contactId: v.contactId,
    });

    return NextResponse.json({ data: result }, { status: result.success ? 201 : 400 });
  } catch (err) {
    return apiError(err);
  }
});
