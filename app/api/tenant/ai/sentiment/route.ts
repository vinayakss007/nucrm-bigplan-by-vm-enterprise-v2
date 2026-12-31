/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/ai/sentiment — Analyze text sentiment with AI
 * GET  /api/tenant/ai/sentiment — Get recent sentiment analyses
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { apiError } from '@/lib/api-error';
import { analyzeSentiment, updateDealSentiment } from '@/lib/ai/sentiment';
import { requireAiFeature } from '@/lib/ai/plan-gate';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { aiSentimentBodySchema } from '@/lib/api/schemas/rest-2';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkRateLimit } from '@/lib/rate-limit';

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    // #3402 — role gate before the plan gate and the provider call.
    const denied = requirePerm(ctx, 'ai.use');
    if (denied) return denied;

    const gate = await requireAiFeature(ctx, 'ai_sentiment');
    if (gate) return gate;

    const limited = await checkRateLimit(req, { action: 'ai_sentiment', max: 30, windowMinutes: 60 });
    if (limited) return limited;

    const parsed = validateBody(aiSentimentBodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const { text, deal_id } = parsed.data;

    const result = await analyzeSentiment(text, ctx.tenantId, ctx.userId);

    // Never persist a keyword heuristic as if it were AI sentiment.
    if (deal_id && result.source === 'ai') {
      await updateDealSentiment(deal_id, ctx.tenantId, result);
    }

    return NextResponse.json({
      success: true,
      data: result,
      ...(result.source === 'rules'
        ? { warning: 'AI provider unavailable — the heuristic result was not saved to the deal.' }
        : {}),
    });
  } catch (err: unknown) {
    void logError({ error: err, context: 'tenant/ai/sentiment POST' });
    return apiError(err);
  }
});
