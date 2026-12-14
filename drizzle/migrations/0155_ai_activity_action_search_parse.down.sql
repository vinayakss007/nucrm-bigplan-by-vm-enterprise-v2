-- Undo 0155: back to 0102's eleven values. Any ai_activity row carrying
-- 'search_parse' makes this fail loudly instead of deleting recorded AI usage.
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
    'sentiment_analysis'
  )
);
