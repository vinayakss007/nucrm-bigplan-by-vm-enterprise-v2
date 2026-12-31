-- Rollback 0003_billing_migration: drop the billing tables 0003 creates.
--
-- DESTRUCTIVE: every row in these tables (contracts, invoices and their lines
-- and payments, orders and their lines, services, service categories) is lost.
-- Take a backup first; a sequential rollback has already undone the later
-- migrations that reference these tables (0030, 0074), and CASCADE removes any
-- reference left behind.
--
-- This file used to drop `subscriptions` Stripe columns and the
-- `payment_methods` table instead. 0003 creates neither (payment_methods comes
-- from 0000_init), so rolling back 0003 destroyed saved payment methods and
-- left all eight of 0003's tables in place (#4513).
--
-- Children before parents; dropping a table also drops its foreign keys and
-- indexes, which covers the 23 constraints 0003 adds.
DROP TABLE IF EXISTS "invoice_payments" CASCADE;
DROP TABLE IF EXISTS "invoice_line_items" CASCADE;
DROP TABLE IF EXISTS "invoices" CASCADE;
DROP TABLE IF EXISTS "order_line_items" CASCADE;
DROP TABLE IF EXISTS "orders" CASCADE;
DROP TABLE IF EXISTS "contracts" CASCADE;
DROP TABLE IF EXISTS "services" CASCADE;
DROP TABLE IF EXISTS "service_categories" CASCADE;
