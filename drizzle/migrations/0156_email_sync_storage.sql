/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0156: synced mailbox storage (#4762).
--
-- Slice 1 gave the Gmail connection and MIME parsing; this is where the parsed
-- messages live. `email_threads` is one row per provider thread per mailbox and
-- `email_messages` one row per provider message, both upserted on the provider
-- ids so the sync cron is idempotent.
--
-- Tenant-scoped: FORCE RLS with the fail-closed tenant_isolation policy (0039
-- shape). All indexes are CONCURRENTLY (#3301 / check-migration-chain).
-- Idempotent: IF NOT EXISTS / DROP POLICY IF EXISTS on every statement.

CREATE TABLE IF NOT EXISTS "email_threads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "mailbox_id" uuid NOT NULL REFERENCES "integrations"("id") ON DELETE cascade,
  "provider_thread_id" text NOT NULL,
  "subject" text,
  "contact_id" uuid REFERENCES "contacts"("id") ON DELETE set null,
  "last_message_at" timestamptz,
  "message_count" integer NOT NULL DEFAULT 0,
  "unread_count" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz DEFAULT now(),
  "deleted_at" timestamptz
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "thread_id" uuid NOT NULL REFERENCES "email_threads"("id") ON DELETE cascade,
  "mailbox_id" uuid NOT NULL REFERENCES "integrations"("id") ON DELETE cascade,
  "provider_message_id" text NOT NULL,
  "direction" text NOT NULL DEFAULT 'inbound',
  "from_email" text NOT NULL,
  "to_emails" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "cc_emails" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "subject" text,
  "snippet" text,
  "body_text" text,
  "body_html" text,
  "sent_at" timestamptz,
  "is_read" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz DEFAULT now(),
  "deleted_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_email_threads_tenant" ON "email_threads" ("tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_email_threads_mailbox_provider" ON "email_threads" ("mailbox_id", "provider_thread_id") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_email_threads_contact" ON "email_threads" ("tenant_id", "contact_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_email_messages_tenant" ON "email_messages" ("tenant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "uq_email_messages_tenant_provider" ON "email_messages" ("tenant_id", "provider_message_id") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_email_messages_thread" ON "email_messages" ("thread_id", "sent_at");
--> statement-breakpoint
ALTER TABLE "email_threads" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "email_threads" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "email_threads";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_threads"
  FOR ALL
  USING (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  )
  WITH CHECK (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  );
--> statement-breakpoint
ALTER TABLE "email_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "email_messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "email_messages";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_messages"
  FOR ALL
  USING (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  )
  WITH CHECK (
    tenant_id IS NULL
    OR tenant_id = (
      CASE
        WHEN NULLIF(current_setting('app.current_tenant', true), '') IS NULL THEN NULL
        ELSE NULLIF(current_setting('app.current_tenant', true), '')::uuid
      END
    )
  );
