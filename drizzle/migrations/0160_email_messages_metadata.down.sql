-- Down for 0160: drop the reply-analysis bag.
ALTER TABLE "email_messages" DROP COLUMN IF EXISTS "metadata";
