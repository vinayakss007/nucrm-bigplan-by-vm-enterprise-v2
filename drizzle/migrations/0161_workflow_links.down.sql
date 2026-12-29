-- Down for 0161: drop the workflow links (indexes and FKs go with the columns).
ALTER TABLE "service_subscriptions" DROP COLUMN IF EXISTS "deal_id";
ALTER TABLE "contracts" DROP COLUMN IF EXISTS "quote_id";
ALTER TABLE "contracts" DROP COLUMN IF EXISTS "deal_id";
ALTER TABLE "projects" DROP COLUMN IF EXISTS "deal_id";
ALTER TABLE "projects" DROP COLUMN IF EXISTS "company_id";
ALTER TABLE "projects" DROP COLUMN IF EXISTS "contact_id";
