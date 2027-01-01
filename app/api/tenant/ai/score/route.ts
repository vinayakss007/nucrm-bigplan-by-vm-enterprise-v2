/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { apiError } from '@/lib/api-error';
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors-server';
import { requireAuth } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contactScores, contacts } from '@/drizzle/schema';
import { eq, and, desc, gte } from 'drizzle-orm';
import { can } from '@/lib/auth/middleware';
import { scoreLead, bulkScoreLeads } from '@/lib/ai/scoring';
import { requireAiFeature } from '@/lib/ai/plan-gate';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { aiScoreBodySchema } from '@/lib/api/schemas/rest-2';
import { withApiRoute } from '@/lib/api/with-api-route';
import { checkRateLimit } from '@/lib/rate-limit';
import { parseLimitOffset } from '@/lib/api/query-params';

/**
 * POST /api/tenant/ai/score
 * Calculate/update contact score using AI Gateway
 * 
 * Body: { contact_id?: string, bulk?: boolean, limit?: number }
 */
export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const gate = await requireAiFeature(ctx, 'ai_lead_scoring');
    if (gate) return gate;

    if (!can(ctx, 'contacts.view_all')) {
      return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
    }

    const limited = await checkRateLimit(request, { action: 'ai_score', max: 30, windowMinutes: 60 });
    if (limited) return limited;

    let raw: unknown;
    try { raw = await readJsonBody(request); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    const parsed = validateBody(aiScoreBodySchema, raw);
    if (parsed instanceof NextResponse) return parsed;
    const { contact_id, bulk, limit } = parsed.data;

    if (bulk) {
      const results = await bulkScoreLeads(ctx.tenantId, ctx.userId, limit || 10);
      return NextResponse.json({ ok: true, count: results.length, results });
    }

    if (!contact_id) {
      return NextResponse.json({ error: 'contact_id is required' }, { status: 400 });
    }

    const result = await scoreLead(ctx.tenantId, ctx.userId, contact_id);

    return NextResponse.json({
      ok: true,
      score: result.score,
      reason: result.reason,
      factors: result.factors,
      // #4738: a policy that queued or refused the write must not look applied.
      applied: result.applied,
      mode: result.mode,
      ...(result.approvalId ? { approval_id: result.approvalId, pending: true } : {}),
      ...(result.refused ? { refused: true } : {}),
    });
 
 
  } catch (error) {
    void logError({ error, context: 'tenant/ai/score POST' });
    return apiError(error);
  }
});

/**
 * GET /api/tenant/ai/score
 * Get contact scores - with optional contact_id for single contact
 *   ?contact_id=xxx - get score for specific contact
 *   (no params) - get top scored contacts
 */
export const GET = withApiRoute(async (request: NextRequest) => {
  try {
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const { searchParams } = new URL(request.url);
    const contactId = searchParams.get('contact_id');

    // Single contact score
    if (contactId) {
      const results = await db.select({
        id: contactScores.id,
        contactId: contactScores.contactId,
        overallScore: contactScores.overallScore,
        scoreFactors: contactScores.scoreFactors,
        createdAt: contactScores.createdAt,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email
      })
      .from(contactScores)
      .innerJoin(contacts, eq(contacts.id, contactScores.contactId))
      .where(and(
        eq(contactScores.contactId, contactId),
        eq(contacts.tenantId, ctx.tenantId)
      ));

      const score = results[0];

      if (!score) {
        return NextResponse.json({ error: 'Score not found' }, { status: 404 });
      }

      return NextResponse.json({ data: score });
    }

    // Top scored contacts
    const { limit } = parseLimitOffset(searchParams, { defaultLimit: 10, maxLimit: 100 });
    const min_score = parseInt(searchParams.get('min_score') || '0');

    const topScoredResults = await db.select({
      id: contactScores.id,
      contactId: contactScores.contactId,
      score: contactScores.overallScore,
      factors: contactScores.scoreFactors,
      lastScoredAt: contactScores.lastCalculatedAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
    })
    .from(contactScores)
    .innerJoin(contacts, eq(contacts.id, contactScores.contactId))
    .where(and(
      eq(contacts.tenantId, ctx.tenantId),
      gte(contactScores.overallScore, min_score)
    ))
    .orderBy(desc(contactScores.overallScore))
    .limit(limit);

    return NextResponse.json({ data: topScoredResults });
 
 
  } catch (error) {
    void logError({ error, context: 'tenant/ai/score GET' });
    return apiError(error);
  }
});
