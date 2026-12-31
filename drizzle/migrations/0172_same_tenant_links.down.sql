/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- Revert 0172: remove the same-workspace link triggers and their function.
-- No data was changed by 0172, so nothing else needs undoing.

DROP TRIGGER IF EXISTS activities_same_tenant_links ON public.activities;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ai_email_drafts_same_tenant_links ON public.ai_email_drafts;
--> statement-breakpoint
DROP TRIGGER IF EXISTS bookings_same_tenant_links ON public.bookings;
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_logs_same_tenant_links ON public.call_logs;
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_notes_same_tenant_links ON public.call_notes;
--> statement-breakpoint
DROP TRIGGER IF EXISTS call_recordings_same_tenant_links ON public.call_recordings;
--> statement-breakpoint
DROP TRIGGER IF EXISTS churn_predictions_same_tenant_links ON public.churn_predictions;
--> statement-breakpoint
DROP TRIGGER IF EXISTS comm_email_drafts_same_tenant_links ON public.comm_email_drafts;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_emails_same_tenant_links ON public.contact_emails;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_lifecycle_history_same_tenant_links ON public.contact_lifecycle_history;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_merge_history_same_tenant_links ON public.contact_merge_history;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contact_scores_same_tenant_links ON public.contact_scores;
--> statement-breakpoint
DROP TRIGGER IF EXISTS contracts_same_tenant_links ON public.contracts;
--> statement-breakpoint
DROP TRIGGER IF EXISTS conversation_metrics_same_tenant_links ON public.conversation_metrics;
--> statement-breakpoint
DROP TRIGGER IF EXISTS csat_surveys_same_tenant_links ON public.csat_surveys;
--> statement-breakpoint
DROP TRIGGER IF EXISTS deal_forecasts_same_tenant_links ON public.deal_forecasts;
--> statement-breakpoint
DROP TRIGGER IF EXISTS deal_products_same_tenant_links ON public.deal_products;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_clicks_same_tenant_links ON public.email_clicks;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_log_same_tenant_links ON public.email_log;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_opens_same_tenant_links ON public.email_opens;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_threads_same_tenant_links ON public.email_threads;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_tracking_same_tenant_links ON public.email_tracking;
--> statement-breakpoint
DROP TRIGGER IF EXISTS follow_ups_same_tenant_links ON public.follow_ups;
--> statement-breakpoint
DROP TRIGGER IF EXISTS form_submissions_same_tenant_links ON public.form_submissions;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoices_same_tenant_links ON public.invoices;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_activities_same_tenant_links ON public.lead_activities;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_assignments_same_tenant_links ON public.lead_assignments;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_offers_same_tenant_links ON public.lead_offers;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_messages_same_tenant_links ON public.lead_warming_messages;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_replies_same_tenant_links ON public.lead_warming_replies;
--> statement-breakpoint
DROP TRIGGER IF EXISTS lead_warming_schedule_same_tenant_links ON public.lead_warming_schedule;
--> statement-breakpoint
DROP TRIGGER IF EXISTS leads_same_tenant_links ON public.leads;
--> statement-breakpoint
DROP TRIGGER IF EXISTS meetings_same_tenant_links ON public.meetings;
--> statement-breakpoint
DROP TRIGGER IF EXISTS orders_same_tenant_links ON public.orders;
--> statement-breakpoint
DROP TRIGGER IF EXISTS quotes_same_tenant_links ON public.quotes;
--> statement-breakpoint
DROP TRIGGER IF EXISTS sequence_enrollments_same_tenant_links ON public.sequence_enrollments;
--> statement-breakpoint
DROP TRIGGER IF EXISTS service_subscriptions_same_tenant_links ON public.service_subscriptions;
--> statement-breakpoint
DROP TRIGGER IF EXISTS services_same_tenant_links ON public.services;
--> statement-breakpoint
DROP TRIGGER IF EXISTS sms_messages_same_tenant_links ON public.sms_messages;
--> statement-breakpoint
DROP TRIGGER IF EXISTS support_tickets_same_tenant_links ON public.support_tickets;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_same_tenant_links ON public.tasks;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ticket_replies_same_tenant_links ON public.ticket_replies;
--> statement-breakpoint
DROP TRIGGER IF EXISTS visitors_same_tenant_links ON public.visitors;
--> statement-breakpoint
DROP TRIGGER IF EXISTS voice_calls_same_tenant_links ON public.voice_calls;
--> statement-breakpoint
DROP TRIGGER IF EXISTS whatsapp_conversations_same_tenant_links ON public.whatsapp_conversations;
--> statement-breakpoint
DROP TRIGGER IF EXISTS workflow_executions_same_tenant_links ON public.workflow_executions;
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.enforce_same_tenant_links();
