/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/reports/ai
 *
 * Turns a sentence into the configuration the existing custom-report form
 * already speaks. The model proposes; lib/reports/ai-plan.ts validates against
 * the real column and operator lists; the deterministic report runner executes.
 * A plan/gateway failure answers `ai: false` and the form is left untouched.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { checkRateLimit } from '@/lib/rate-limit';
import { requireAiFeature } from '@/lib/ai/plan-gate';
import { chat } from '@/lib/ai/gateway';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { REPORT_COLUMNS } from '@/lib/reports/report-columns';
import { REPORT_FILTER_OPS } from '@/lib/reports/report-filters';
import { AI_REPORT_TYPES, fallbackReportPlan, parseAiReportPlan } from '@/lib/reports/ai-plan';

const SYSTEM_PROMPT = `You configure a CRM report. Answer ONLY with JSON, no markdown:
{"name":"<short report name>","type":"<one report type>","columns":["<column>"],"filters":[{"column":"<column>","op":"<operator>","value":"<value>"}]}

Report types and the ONLY columns allowed for each:
${AI_REPORT_TYPES.map((type) => `- ${type}: ${REPORT_COLUMNS[type].join(', ')}`).join('\n')}

Operators: ${REPORT_FILTER_OPS.map((op) => op.id).join(', ')}.
Rules: a column must belong to the chosen type; at most 12 columns and 8 filters;
omit a filter you are unsure about; never write SQL or invent a column.`;

const bodySchema = z.object({
  q: z.string().trim().min(1).max(300),
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await checkRateLimit(req, { action: 'reports_ai', max: 30, windowMinutes: 60 });
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const denied = requirePerm(ctx, 'reports.create');
    if (denied) return denied;

    const parsed = validateBody(bodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const q = parsed.data.q;

    const gate = await requireAiFeature(ctx, 'ai_report');
    if (gate) {
      return NextResponse.json({ data: fallbackReportPlan() });
    }

    try {
      const response = await chat({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        // `chk_ai_activity_action` (0102) is the DB vocabulary for this column;
        // an unlisted literal makes logActivity swallow the row and loses the
        // billing with it. `insights` is the admitted category this parse
        // belongs to (#4698).
        action: 'insights',
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: q }],
        max_tokens: 500,
        temperature: 0,
      });
      return NextResponse.json({ data: parseAiReportPlan(response.text) });
    } catch (aiErr) {
      void logError({ error: aiErr, context: 'tenant/reports/ai gateway', level: 'warning' });
      return NextResponse.json({ data: fallbackReportPlan() });
    }
  } catch (err) {
    return apiError(err);
  }
});
