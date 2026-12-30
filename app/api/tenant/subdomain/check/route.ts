/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { withApiRoute } from '@/lib/api/with-api-route';
import { RESERVED_SUBDOMAINS } from '@/lib/security/workspace-domains';

// One list for the availability check and the PATCH /api/tenant/workspace write (H3).
const RESERVED = RESERVED_SUBDOMAINS;

export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;
    const subdomain = new URL(request.url).searchParams.get('subdomain')?.toLowerCase()?.trim();
    if (!subdomain || subdomain.length < 3) return NextResponse.json({ available:false, reason:'Too short (min 3 chars)' });
    if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(subdomain)) return NextResponse.json({ available:false, reason:'Only lowercase letters, numbers, hyphens' });
    if (RESERVED.includes(subdomain)) return NextResponse.json({ available:false, reason:'Reserved subdomain' });

    const existing = await db.query.tenants.findFirst({
      where: eq(tenants.subdomain, subdomain),
      columns: { id: true }
    });

    const isCurrent = existing?.id === ctx.tenantId;
    return NextResponse.json({ available: !existing || isCurrent, current: isCurrent });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
