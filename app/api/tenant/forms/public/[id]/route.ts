/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { forms, tenants } from '@/drizzle/schema';
import { eq } from 'drizzle-orm';
import { isEntityId } from '@/lib/id';
import { withFormLookupContext } from '@/lib/db/form-capture-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { isTenantServingPublicForms } from '@/lib/forms/public-tenant-status';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const limited = await checkRateLimit(req, { action: 'public-form-view', max: 60, windowMinutes: 1 });
    if (limited) return limited;

    const { id } = await params;
    if (!isEntityId(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // #3163: this handler runs for a visitor with no session, so it had no
    // tenant context — and `forms` is FORCE-RLS'd on `app.current_tenant`, which
    // the pool pins to '' (#2446's class). The read returned nothing for a form
    // that exists and is published, and this route answered 404. The lookup
    // context (migration 0132) is what makes the row visible: one form id,
    // SELECT only, nothing else on the table.
    const [form] = await withFormLookupContext(id, tx => tx
      .select({
        id: forms.id,
        name: forms.name,
        fields: forms.fields,
        description: forms.description,
        settings: forms.settings,
        isActive: forms.isActive,
        tenantStatus: tenants.status,
        trialEndsAt: tenants.trialEndsAt,
        tenantDeletedAt: tenants.deletedAt,
      })
      .from(forms)
      .innerJoin(tenants, eq(tenants.id, forms.tenantId))
      .where(eq(forms.id, id))
      .limit(1));

    // #2119: distinguish "form gone/unpublished" (404) from "tenant not
    // active" (403 + machine-readable code) so visitors get a truthful
    // message and support has a signal instead of a silent 404.
    if (!form || !form.isActive) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    // Trialing workspaces serve their forms; suspended, cancelled, deleted and
    // expired-trial ones do not (lib/forms/public-tenant-status.ts).
    if (!isTenantServingPublicForms({
      status: form.tenantStatus, trialEndsAt: form.trialEndsAt, deletedAt: form.tenantDeletedAt,
    })) {
      return NextResponse.json(
        { error: 'This form is temporarily unavailable', code: 'TENANT_NOT_ACTIVE' },
        { status: 403 }
      );
    }

    return NextResponse.json({
      id: form.id,
      name: form.name,
      fields: form.fields,
      description: form.description,
      settings: { success_message: (form.settings as Record<string, unknown>)?.success_message as string ?? 'Thank you!' }
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function OPTIONS() {
  return new Response(null, { headers: { 'Access-Control-Allow-Methods': 'GET' } });
}
