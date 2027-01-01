/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0169 down: drop the tenant-scoped link FKs and the (tenant_id, id) keys they
-- reference. The bare id FKs from earlier migrations stay, so links still
-- have to exist; they just no longer have to be in the same workspace.

ALTER TABLE "deals" DROP CONSTRAINT IF EXISTS "deals_tenant_contact_id_fk";
ALTER TABLE "deals" DROP CONSTRAINT IF EXISTS "deals_tenant_company_id_fk";
ALTER TABLE "leads" DROP CONSTRAINT IF EXISTS "leads_tenant_contact_id_fk";
ALTER TABLE "leads" DROP CONSTRAINT IF EXISTS "leads_tenant_company_id_fk";
ALTER TABLE "contacts" DROP CONSTRAINT IF EXISTS "contacts_tenant_company_id_fk";
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_contact_id_fk";
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_deal_id_fk";
ALTER TABLE "tasks" DROP CONSTRAINT IF EXISTS "tasks_tenant_company_id_fk";
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_contact_id_fk";
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_deal_id_fk";
ALTER TABLE "activities" DROP CONSTRAINT IF EXISTS "activities_tenant_company_id_fk";

DROP INDEX CONCURRENTLY IF EXISTS "contacts_tenant_id_id_key";
DROP INDEX CONCURRENTLY IF EXISTS "companies_tenant_id_id_key";
DROP INDEX CONCURRENTLY IF EXISTS "deals_tenant_id_id_key";
