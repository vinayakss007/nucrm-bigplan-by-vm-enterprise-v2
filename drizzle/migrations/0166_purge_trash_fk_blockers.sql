-- 0166: the last three foreign keys that make purge_trash() abort (#5401).
--
-- purge_trash() hard-deletes contacts, deals, companies and tasks that have sat
-- in trash for 30 days. Every other foreign key onto those four tables already
-- has ON DELETE SET NULL or CASCADE (0076 fixed email_log and form_submissions).
-- These three were still NO ACTION from 0000_init, so a single referencing row
-- failed the whole DELETE and nothing in that workspace's trash was ever purged:
--
--   contact_merge_history.primary_contact_id -> contacts(id)  NO ACTION
--   contact_merge_history.merged_contact_id  -> contacts(id)  NO ACTION
--   ai_email_drafts.deal_id                  -> deals(id)     NO ACTION
--
-- A merge soft-deletes the duplicate contact, so every merged workspace hit
-- this 30 days after its first merge. Reproduced on a chain-built database:
--   ERROR: update or delete on table "contacts" violates foreign key constraint
--   "contact_merge_history_merged_contact_id_contacts_id_fk"
--
-- All three become SET NULL. The merge history row survives as the audit
-- record (merged_fields keeps what the merge combined); it just stops pointing
-- at a contact that no longer exists. That needs both pointers to be nullable.
-- ai_email_drafts.deal_id is already nullable, and drizzle/schema/automation.ts
-- has always declared it SET NULL; the database never matched.
--
-- NOT VALID then VALIDATE: the existing rows already satisfy each key (the old
-- constraint enforced it), so the add takes only a brief lock and the
-- validation scan does not block writes. Idempotent.

ALTER TABLE "contact_merge_history" ALTER COLUMN "primary_contact_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "contact_merge_history" ALTER COLUMN "merged_contact_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "contact_merge_history" DROP CONSTRAINT IF EXISTS "contact_merge_history_primary_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "contact_merge_history" ADD CONSTRAINT "contact_merge_history_primary_contact_id_contacts_id_fk"
  FOREIGN KEY ("primary_contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL NOT VALID;
--> statement-breakpoint
ALTER TABLE "contact_merge_history" VALIDATE CONSTRAINT "contact_merge_history_primary_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "contact_merge_history" DROP CONSTRAINT IF EXISTS "contact_merge_history_merged_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "contact_merge_history" ADD CONSTRAINT "contact_merge_history_merged_contact_id_contacts_id_fk"
  FOREIGN KEY ("merged_contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL NOT VALID;
--> statement-breakpoint
ALTER TABLE "contact_merge_history" VALIDATE CONSTRAINT "contact_merge_history_merged_contact_id_contacts_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_email_drafts" DROP CONSTRAINT IF EXISTS "ai_email_drafts_deal_id_deals_id_fk";
--> statement-breakpoint
ALTER TABLE "ai_email_drafts" ADD CONSTRAINT "ai_email_drafts_deal_id_deals_id_fk"
  FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE SET NULL NOT VALID;
--> statement-breakpoint
ALTER TABLE "ai_email_drafts" VALIDATE CONSTRAINT "ai_email_drafts_deal_id_deals_id_fk";
