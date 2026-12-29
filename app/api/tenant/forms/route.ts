/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requireModule } from '@/lib/auth/middleware';
import { checkLimit } from '@/lib/usage/middleware';
import { db } from '@/drizzle/db';
import { forms } from '@/drizzle/schema';
import { eq, and, desc, sql } from 'drizzle-orm';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { createFormSchema } from '@/lib/api/schemas';
import { withApiRoute } from '@/lib/api/with-api-route';
import { parseLimitOffset } from '@/lib/api/query-params';
import { runtimeAppUrlEnv } from '@/lib/app-url';

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'forms-builder');
    if (modErr) return modErr;

    const { searchParams } = new URL(req.url);
    const { limit, offset } = parseLimitOffset(searchParams, { defaultLimit: 20, maxLimit: 100 });

    const [countResult] = await db.select({ count: sql<number>`count(*)::int` })
      .from(forms)
      .where(and(eq(forms.tenantId, ctx.tenantId), sql`${forms.deletedAt} IS NULL`));

    const allForms = await db.query.forms.findMany({
      limit,
      offset,
      where: and(eq(forms.tenantId, ctx.tenantId), sql`${forms.deletedAt} IS NULL`),
      orderBy: [desc(forms.createdAt)]
    });

    const appUrl = runtimeAppUrlEnv() || 'http://localhost:3000';
  
    const total = countResult?.count ?? 0;
 
    const formsWithEmbed = allForms.map((f) => {
      const { tenantId: _tenantId, ...safe } = f as typeof f & { tenantId?: string };
      return {
        ...safe,
        embed_code: `<iframe src="${appUrl}/lead-capture?form=${f.id}" 
  style="width:100%;min-height:500px;border:none;border-radius:8px;" 
  title="${f.name}" loading="lazy" allow="clipboard-write"></iframe>
<!-- Powered by abetworks.in — NuCRM -->`,
        public_url: `${appUrl}/lead-capture?form=${f.id}`
      };
    });

    return NextResponse.json({ data: formsWithEmbed, total, limit, offset, hasMore: offset + allForms.length < total });
 
 
  } catch (err) {
    return apiError(err);
  }
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(req, 'forms', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const modErr = await requireModule(ctx, 'forms-builder');
    if (modErr) return modErr;

    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const overLimit = await checkLimit(ctx, 'forms');
    if (overLimit) return overLimit;

    const rawBody = await readJsonBody(req);
    const validated = validateBody(createFormSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const v = validated.data;
    const { name, description, fields = [], redirect_url, success_message } = v;

    const slug = name.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'').slice(0,40) + '-' + Date.now().toString(36);
    
    const formSettings = v.settings ?? { redirect_url: redirect_url || null, success_message: success_message || null };

    const [newForm] = await db.insert(forms)
      .values({
        tenantId: ctx.tenantId,
        name: name.trim(),
        slug,
        description: description?.trim() || null,
        fields: fields,
        settings: formSettings,
        createdBy: ctx.userId
      })
      .returning();

    if (!newForm) {
      return apiError(new Error('Form insert returned no row'));
    }

    // Generate embed code with abetworks branding
    const appUrl = runtimeAppUrlEnv() || 'http://localhost:3000';
    const embedCode = `<iframe src="${appUrl}/lead-capture?form=${newForm.id}" 
  style="width:100%;min-height:500px;border:none;border-radius:8px;" 
  title="${name.trim()}" loading="lazy"
  allow="clipboard-write"></iframe>
<!-- Powered by abetworks.in — NuCRM -->`;

    const { tenantId: _tenantId, ...safeForm } = newForm as typeof newForm & { tenantId?: string };
    return NextResponse.json({ 
      data: { ...safeForm, embed_code: embedCode, public_url: `${appUrl}/lead-capture?form=${newForm.id}` }
    }, { status: 201 });
 
 
  } catch (err) {
    return apiError(err);
  }
});
