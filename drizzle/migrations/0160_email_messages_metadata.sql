-- 0160: reply analysis for synced inbound email (#4621).
--
-- `email_messages` stores what the mailbox provider returned; the intent read
-- of an inbound reply (AI with a deterministic keyword fallback) had nowhere to
-- live, so the conversation projection could not show it the way warming
-- replies do. One jsonb bag, defaulted, so existing rows and every insert that
-- does not analyze stay valid.
ALTER TABLE "email_messages" ADD COLUMN IF NOT EXISTS "metadata" jsonb DEFAULT '{}'::jsonb;
