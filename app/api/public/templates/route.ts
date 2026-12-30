/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextResponse } from 'next/server';
import { withApiRoute } from '@/lib/api/with-api-route';
import { listActiveTemplates } from '@/lib/templates/resolve';
import { logError } from '@/lib/errors-server';
import { apiFail } from '@/lib/api/api-envelope';

/**
 * GET /api/public/templates — the industry list for the signup dropdown.
 * Public on purpose: it exposes only slug, name and icon of active templates,
 * never their pipelines, fields or automations. A failed read answers 500 with
 * the error envelope (not an empty list, #2825); the signup page then shows General only.
 */
export const GET = withApiRoute(async () => {
  try {
    const templates = await listActiveTemplates();
    const data = templates
      .filter((t) => t.slug)
      .map((t) => ({ slug: t.slug as string, name: t.name, icon: t.icon }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ data });
  } catch (err) {
    void logError({ error: err, context: 'public/templates', level: 'warning' });
    return NextResponse.json(apiFail('INTERNAL_ERROR', 'Could not load templates'), { status: 500 });
  }
});
