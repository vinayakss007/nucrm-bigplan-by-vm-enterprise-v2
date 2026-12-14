-- 0155: ai_activity.action must admit the natural-language search parser.
--
-- app/api/tenant/search/ai/route.ts (#4694) calls the gateway with
--   action: 'search_parse'
-- but chk_ai_activity_action (0050, widened by 0102) does not list it. The
-- gateway's logActivity write is check_violation-caught, so the AI call
-- succeeds while its ai_activity row (and the usage/billing keyed off it) is
-- silently dropped. tests/unit/ai/gateway-activity-actions.test.ts now scans
-- call sites for exactly this class.
--
-- Widen rather than rename: search parsing is its own capability, and 0102's
-- precedent is to extend the DB vocabulary for real features instead of
-- folding them into an unrelated action. The down restores 0102's list and
-- fails loudly if a 'search_parse' row exists, which is correct for an
-- audit-ish table.
ALTER TABLE "ai_activity" DROP CONSTRAINT IF EXISTS "chk_ai_activity_action";
--> statement-breakpoint
ALTER TABLE "ai_activity" ADD CONSTRAINT "chk_ai_activity_action" CHECK (
  "action" IN (
    'draft', 'lead_scoring', 'predict_deal',
    'enrich_contact', 'suggest_followup', 'summarize',
    'insights',
    'email_draft',
    'auto_followup',
    'score_lead',
    'sentiment_analysis',
    'search_parse'
  )
);
