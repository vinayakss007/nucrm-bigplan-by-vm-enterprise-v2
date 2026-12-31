/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0172: reject links to another workspace's records (#5476).
--
-- Link columns (contact_id, company_id, deal_id, lead_id, ...) carry plain
-- single-column FKs to contacts/companies/deals/leads. An FK proves only that
-- the id exists somewhere, so workspace B could store workspace A's ids, and
-- when A hard-deleted its record the FK action (ON DELETE SET NULL / CASCADE)
-- rewrote or deleted B's rows. Measured on production with two QA workspaces.
--
-- One trigger function, enforce_same_tenant_links(), takes (column, target
-- table) pairs in TG_ARGV. For each non-NULL link it reads the target row's
-- tenant_id by primary key and raises SQLSTATE 23503 (foreign_key_violation)
-- unless it equals NEW.tenant_id. On UPDATE a pair is checked only when the
-- link or tenant_id changed, and the trigger is declared `UPDATE OF tenant_id,
-- <link columns>`, so updates that do not set a link column never fire it.
-- A nonexistent id and another workspace's id get the same error text, so the
-- check is no existence oracle beyond the FK's own.
--
-- Why SECURITY DEFINER + SET app.is_super_admin = 'true':
-- contacts, companies, deals and leads are FORCE ROW LEVEL SECURITY and their
-- tenant_isolation policy ORs on app.is_super_admin. In production the owner
-- (nucrm, the migration role) is neither superuser nor BYPASSRLS, so FORCE
-- applies to it as well; definer rights alone would still see only the
-- caller's tenant. The function-level SET makes the lookup see every row and
-- compare tenant ids exactly, so the app role under RLS, the owner, workers
-- and superadmin/bypass connections all get the same answer. PostgreSQL
-- restores a function-level SET when the function returns or raises, so the
-- marker never leaks into the caller's transaction. It is safe because the
-- function only runs `SELECT tenant_id FROM public.<target> WHERE id = $1`
-- for one of four fixed target tables (static SQL, no dynamic statements),
-- returns nothing to the caller but pass/raise, and search_path is pinned.
-- A trigger function cannot be called directly, and EXECUTE is revoked from
-- PUBLIC (trigger firing does not check EXECUTE; CREATE TRIGGER does).
--
-- Scope: every table with a NOT NULL tenant_id and a single-column FK to one
-- of the four tables in drizzle/schema (79 columns on 48 tables;
-- contact_tags and lead_tags have no tenant_id and are skipped), MINUS the 11
-- links that #5481's 0169_tenant_scoped_links already enforces with composite
-- (tenant_id, <link>) -> (tenant_id, id) FKs, so no link is checked twice:
--   deals.contact_id, deals.company_id, leads.contact_id, leads.company_id,
--   contacts.company_id, tasks.contact_id, tasks.deal_id, tasks.company_id,
--   activities.contact_id, activities.deal_id, activities.company_id.
-- That leaves 68 columns on 46 tables (deals and contacts need no trigger;
-- leads keeps converted_contact_id, tasks and activities keep lead_id).
-- visitors.identified_contact_id has the FK in the schema (and in db:sync
-- databases) but not in the migration chain; it is guarded anyway.
-- tests/unit/cross-tenant-link-guard-5476.test.ts pins this list to the schema
-- and the excluded pairs to 0169's composite FKs.
--
-- Existing rows are NOT checked or changed; the trigger guards new writes.
-- Run scripts/report-cross-tenant-links.ts after deploy to list existing
-- cross-tenant links. CREATE TRIGGER takes a brief SHARE ROW EXCLUSIVE lock
-- per table; nothing scans data.

CREATE OR REPLACE FUNCTION public.enforce_same_tenant_links()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET app.is_super_admin = 'true'
AS $$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb;
  row_tenant uuid := (new_row ->> 'tenant_id')::uuid;
  tenant_changed boolean := false;
  col text;
  target text;
  link text;
  owner_tenant uuid;
  i integer;
BEGIN
  IF row_tenant IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    old_row := to_jsonb(OLD);
    tenant_changed := row_tenant IS DISTINCT FROM (old_row ->> 'tenant_id')::uuid;
  END IF;

  FOR i IN 0 .. TG_NARGS - 2 BY 2 LOOP
    col := TG_ARGV[i];
    target := TG_ARGV[i + 1];
    link := new_row ->> col;
    CONTINUE WHEN link IS NULL;
    CONTINUE WHEN TG_OP = 'UPDATE' AND NOT tenant_changed
      AND link IS NOT DISTINCT FROM (old_row ->> col);

    -- Static statements per target (cached plans, no dynamic SQL). A target
    -- outside the four is a mistake in a trigger definition, not user input.
    owner_tenant := NULL;
    CASE target
      WHEN 'contacts' THEN
        SELECT t.tenant_id INTO owner_tenant FROM public.contacts t WHERE t.id = link::uuid;
      WHEN 'companies' THEN
        SELECT t.tenant_id INTO owner_tenant FROM public.companies t WHERE t.id = link::uuid;
      WHEN 'deals' THEN
        SELECT t.tenant_id INTO owner_tenant FROM public.deals t WHERE t.id = link::uuid;
      WHEN 'leads' THEN
        SELECT t.tenant_id INTO owner_tenant FROM public.leads t WHERE t.id = link::uuid;
      ELSE
        RAISE EXCEPTION 'enforce_same_tenant_links: unsupported target table %', target;
    END CASE;

    IF owner_tenant IS DISTINCT FROM row_tenant THEN
      RAISE EXCEPTION '% does not reference a record in this workspace', col
        USING ERRCODE = '23503',
              CONSTRAINT = 'same_tenant_link',
              COLUMN = col,
              TABLE = TG_TABLE_NAME,
              SCHEMA = TG_TABLE_SCHEMA;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enforce_same_tenant_links() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS activities_same_tenant_links ON public.activities;
--> statement-breakpoint
CREATE TRIGGER activities_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, lead_id ON public.activities
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS ai_email_drafts_same_tenant_links ON public.ai_email_drafts;
--> statement-breakpoint
CREATE TRIGGER ai_email_drafts_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, deal_id ON public.ai_email_drafts
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS bookings_same_tenant_links ON public.bookings;
--> statement-breakpoint
CREATE TRIGGER bookings_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_logs_same_tenant_links ON public.call_logs;
--> statement-breakpoint
CREATE TRIGGER call_logs_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id, deal_id ON public.call_logs
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_notes_same_tenant_links ON public.call_notes;
--> statement-breakpoint
CREATE TRIGGER call_notes_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.call_notes
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_recordings_same_tenant_links ON public.call_recordings;
--> statement-breakpoint
CREATE TRIGGER call_recordings_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.call_recordings
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS churn_predictions_same_tenant_links ON public.churn_predictions;
--> statement-breakpoint
CREATE TRIGGER churn_predictions_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.churn_predictions
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS comm_email_drafts_same_tenant_links ON public.comm_email_drafts;
--> statement-breakpoint
CREATE TRIGGER comm_email_drafts_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, deal_id ON public.comm_email_drafts
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_emails_same_tenant_links ON public.contact_emails;
--> statement-breakpoint
CREATE TRIGGER contact_emails_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.contact_emails
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_lifecycle_history_same_tenant_links ON public.contact_lifecycle_history;
--> statement-breakpoint
CREATE TRIGGER contact_lifecycle_history_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.contact_lifecycle_history
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_merge_history_same_tenant_links ON public.contact_merge_history;
--> statement-breakpoint
CREATE TRIGGER contact_merge_history_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, merged_contact_id, primary_contact_id ON public.contact_merge_history
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('merged_contact_id', 'contacts', 'primary_contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_scores_same_tenant_links ON public.contact_scores;
--> statement-breakpoint
CREATE TRIGGER contact_scores_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.contact_scores
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS contracts_same_tenant_links ON public.contracts;
--> statement-breakpoint
CREATE TRIGGER contracts_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id ON public.contracts
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS conversation_metrics_same_tenant_links ON public.conversation_metrics;
--> statement-breakpoint
CREATE TRIGGER conversation_metrics_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.conversation_metrics
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS csat_surveys_same_tenant_links ON public.csat_surveys;
--> statement-breakpoint
CREATE TRIGGER csat_surveys_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.csat_surveys
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS deal_forecasts_same_tenant_links ON public.deal_forecasts;
--> statement-breakpoint
CREATE TRIGGER deal_forecasts_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, deal_id ON public.deal_forecasts
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS deal_products_same_tenant_links ON public.deal_products;
--> statement-breakpoint
CREATE TRIGGER deal_products_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, deal_id ON public.deal_products
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_clicks_same_tenant_links ON public.email_clicks;
--> statement-breakpoint
CREATE TRIGGER email_clicks_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.email_clicks
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_log_same_tenant_links ON public.email_log;
--> statement-breakpoint
CREATE TRIGGER email_log_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.email_log
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_opens_same_tenant_links ON public.email_opens;
--> statement-breakpoint
CREATE TRIGGER email_opens_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.email_opens
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_threads_same_tenant_links ON public.email_threads;
--> statement-breakpoint
CREATE TRIGGER email_threads_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.email_threads
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_tracking_same_tenant_links ON public.email_tracking;
--> statement-breakpoint
CREATE TRIGGER email_tracking_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.email_tracking
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS follow_ups_same_tenant_links ON public.follow_ups;
--> statement-breakpoint
CREATE TRIGGER follow_ups_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, deal_id, lead_id ON public.follow_ups
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'deal_id', 'deals', 'lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS form_submissions_same_tenant_links ON public.form_submissions;
--> statement-breakpoint
CREATE TRIGGER form_submissions_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.form_submissions
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoices_same_tenant_links ON public.invoices;
--> statement-breakpoint
CREATE TRIGGER invoices_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id, deal_id ON public.invoices
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_activities_same_tenant_links ON public.lead_activities;
--> statement-breakpoint
CREATE TRIGGER lead_activities_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, lead_id ON public.lead_activities
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_assignments_same_tenant_links ON public.lead_assignments;
--> statement-breakpoint
CREATE TRIGGER lead_assignments_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, lead_id ON public.lead_assignments
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_offers_same_tenant_links ON public.lead_offers;
--> statement-breakpoint
CREATE TRIGGER lead_offers_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, lead_id ON public.lead_offers
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_messages_same_tenant_links ON public.lead_warming_messages;
--> statement-breakpoint
CREATE TRIGGER lead_warming_messages_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.lead_warming_messages
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_replies_same_tenant_links ON public.lead_warming_replies;
--> statement-breakpoint
CREATE TRIGGER lead_warming_replies_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.lead_warming_replies
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_schedule_same_tenant_links ON public.lead_warming_schedule;
--> statement-breakpoint
CREATE TRIGGER lead_warming_schedule_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.lead_warming_schedule
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS leads_same_tenant_links ON public.leads;
--> statement-breakpoint
CREATE TRIGGER leads_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, converted_contact_id ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('converted_contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS meetings_same_tenant_links ON public.meetings;
--> statement-breakpoint
CREATE TRIGGER meetings_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, deal_id ON public.meetings
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS orders_same_tenant_links ON public.orders;
--> statement-breakpoint
CREATE TRIGGER orders_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS quotes_same_tenant_links ON public.quotes;
--> statement-breakpoint
CREATE TRIGGER quotes_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id, deal_id ON public.quotes
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS sequence_enrollments_same_tenant_links ON public.sequence_enrollments;
--> statement-breakpoint
CREATE TRIGGER sequence_enrollments_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.sequence_enrollments
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS service_subscriptions_same_tenant_links ON public.service_subscriptions;
--> statement-breakpoint
CREATE TRIGGER service_subscriptions_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id ON public.service_subscriptions
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS services_same_tenant_links ON public.services;
--> statement-breakpoint
CREATE TRIGGER services_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id ON public.services
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS sms_messages_same_tenant_links ON public.sms_messages;
--> statement-breakpoint
CREATE TRIGGER sms_messages_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.sms_messages
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS support_tickets_same_tenant_links ON public.support_tickets;
--> statement-breakpoint
CREATE TRIGGER support_tickets_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, company_id, contact_id, deal_id, lead_id ON public.support_tickets
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('company_id', 'companies', 'contact_id', 'contacts', 'deal_id', 'deals', 'lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_same_tenant_links ON public.tasks;
--> statement-breakpoint
CREATE TRIGGER tasks_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, lead_id ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('lead_id', 'leads');
--> statement-breakpoint
DROP TRIGGER IF EXISTS ticket_replies_same_tenant_links ON public.ticket_replies;
--> statement-breakpoint
CREATE TRIGGER ticket_replies_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.ticket_replies
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS visitors_same_tenant_links ON public.visitors;
--> statement-breakpoint
CREATE TRIGGER visitors_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, identified_contact_id ON public.visitors
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('identified_contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS voice_calls_same_tenant_links ON public.voice_calls;
--> statement-breakpoint
CREATE TRIGGER voice_calls_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, deal_id ON public.voice_calls
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'deal_id', 'deals');
--> statement-breakpoint
DROP TRIGGER IF EXISTS whatsapp_conversations_same_tenant_links ON public.whatsapp_conversations;
--> statement-breakpoint
CREATE TRIGGER whatsapp_conversations_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id ON public.whatsapp_conversations
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts');
--> statement-breakpoint
DROP TRIGGER IF EXISTS workflow_executions_same_tenant_links ON public.workflow_executions;
--> statement-breakpoint
CREATE TRIGGER workflow_executions_same_tenant_links
BEFORE INSERT OR UPDATE OF tenant_id, contact_id, lead_id ON public.workflow_executions
FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_links('contact_id', 'contacts', 'lead_id', 'leads');
