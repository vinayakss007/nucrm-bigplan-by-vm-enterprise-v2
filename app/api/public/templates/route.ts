/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextResponse } from 'next/server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { listActiveTemplates } from '@/lib/templates/resolve';

/**
 * GET /api/public/templates — the industry list for the signup dropdown.
 * Public on purpose: it exposes only slug, name and icon of active templates,
 * never their pipelines, fields or automations. A failed read returns an empty
 * list so signup still works with the general workspace.
 */
export const GET = withApiRoute(async () => {
  try {
    const templates = await listActiveTemplates();
    const data = templates
      .filter((t) => t.slug)
      .map((t) => ({ slug: t.slug as string, name: t.name, icon: t.icon }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ data: [] });
  }
});
