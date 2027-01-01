-- Rollback 0030_add_fk_constraints_billing_documents: drop the foreign keys 0030 adds.
--
-- This file used to drop six constraints 0030 never creates (invoices_tenant_id_fk,
-- documents_folder_id_fk, ...). With IF EXISTS each was a silent no-op, so a
-- rollback left all ten of 0030's keys in place (#4513). The names below are the
-- ones 0030 writes.
--
-- The tenant_id columns 0030 adds with ADD COLUMN IF NOT EXISTS are left alone:
-- they may have existed before 0030, and dropping them would lose tenant scoping.
ALTER TABLE "invoice_line_items" DROP CONSTRAINT IF EXISTS "fk_invoice_line_items_invoice";
ALTER TABLE "invoice_line_items" DROP CONSTRAINT IF EXISTS "fk_invoice_line_items_tenant";
ALTER TABLE "invoice_payments" DROP CONSTRAINT IF EXISTS "fk_invoice_payments_invoice";
ALTER TABLE "invoice_payments" DROP CONSTRAINT IF EXISTS "fk_invoice_payments_recorded_by";
ALTER TABLE "invoice_payments" DROP CONSTRAINT IF EXISTS "fk_invoice_payments_tenant";
ALTER TABLE "order_line_items" DROP CONSTRAINT IF EXISTS "fk_order_line_items_order";
ALTER TABLE "order_line_items" DROP CONSTRAINT IF EXISTS "fk_order_line_items_tenant";
ALTER TABLE "service_subscriptions" DROP CONSTRAINT IF EXISTS "fk_service_subscriptions_contact";
ALTER TABLE "service_subscriptions" DROP CONSTRAINT IF EXISTS "fk_service_subscriptions_company";
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "fk_documents_uploaded_by";
