/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/search/ai (#4692)
 *
 * Turns "won deals over 10k from Acme this quarter" into the bounded filter
 * object the existing advanced-search route executes. The model is a parser
 * here, never an executor: its answer is validated by lib/search/ai-plan.ts,
 * and any plan/gateway failure answers the plain-query fallback instead of an
 * error, because search must keep working without AI.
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
import { fallbackSearchPlan, parseAiSearchPlan } from '@/lib/search/ai-plan';

const SYSTEM_PROMPT = `You translate a CRM user's sentence into a search plan.
Answer ONLY with JSON, no markdown, in this shape:
{"query":"<free text to match>","type":"all|contacts|leads|deals|companies|tasks","filters":{}}
Allowed filters, all optional: status (string[]), stage (string[]), source (string[]),
industry (string[]), priority (string[]), tags (string[]), dateFrom (YYYY-MM-DD),
dateTo (YYYY-MM-DD), valueMin (number), valueMax (number).
Rules: use only these keys; omit a filter you are not sure about; never write SQL or
column names; "type" is "all" when the user did not name one record kind.`;

const bodySchema = z.object({
  q: z.string().trim().min(1).max(300),
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await checkRateLimit(req, { action: 'search_ai', max: 30, windowMinutes: 60 });
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const denied = requirePerm(ctx, 'ai.use');
    if (denied) return denied;

    const parsed = validateBody(bodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const q = parsed.data.q;

    // AI is an enhancement: a plan that lacks it still searches.
    const gate = await requireAiFeature(ctx, 'ai_search');
    if (gate) {
      return NextResponse.json({ data: fallbackSearchPlan(q) });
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
        max_tokens: 400,
        temperature: 0,
      });
      return NextResponse.json({ data: parseAiSearchPlan(response.text, q) });
    } catch (aiErr) {
      void logError({ error: aiErr, context: 'tenant/search/ai gateway', level: 'warning' });
      return NextResponse.json({ data: fallbackSearchPlan(q) });
    }
  } catch (err) {
    return apiError(err);
  }
});
