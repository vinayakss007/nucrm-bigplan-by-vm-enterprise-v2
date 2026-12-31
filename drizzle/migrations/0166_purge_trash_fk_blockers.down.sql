-- Rollback 0166: put the three foreign keys back to NO ACTION.
--
-- This brings back the purge_trash() failure #5401 fixed. NOT NULL on the two
-- merge-history pointers is restored only when no row has lost its contact:
-- once a purge has set one to NULL there is no value to put back, and failing
-- the rollback over an audit row would be worse than leaving the column
-- nullable.

ALTER TABLE "ai_email_drafts" DROP CONSTRAINT IF EXISTS "ai_email_drafts_deal_id_deals_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_email_drafts" ADD CONSTRAINT "ai_email_drafts_deal_id_deals_id_fk"
  FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id");
--> statement-breakpoint
ALTER TABLE "contact_merge_history" DROP CONSTRAINT IF EXISTS "contact_merge_history_merged_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "contact_merge_history" ADD CONSTRAINT "contact_merge_history_merged_contact_id_contacts_id_fk"
  FOREIGN KEY ("merged_contact_id") REFERENCES "public"."contacts"("id");
--> statement-breakpoint
ALTER TABLE "contact_merge_history" DROP CONSTRAINT IF EXISTS "contact_merge_history_primary_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "contact_merge_history" ADD CONSTRAINT "contact_merge_history_primary_contact_id_contacts_id_fk"
  FOREIGN KEY ("primary_contact_id") REFERENCES "public"."contacts"("id");
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "contact_merge_history" WHERE "primary_contact_id" IS NULL) THEN
    ALTER TABLE "contact_merge_history" ALTER COLUMN "primary_contact_id" SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "contact_merge_history" WHERE "merged_contact_id" IS NULL) THEN
    ALTER TABLE "contact_merge_history" ALTER COLUMN "merged_contact_id" SET NOT NULL;
  END IF;
END;
$$;
