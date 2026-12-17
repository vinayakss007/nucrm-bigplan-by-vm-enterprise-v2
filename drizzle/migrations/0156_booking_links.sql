-- 0156: public booking links and bookings (#4628).
--
-- The calendar providers and the `meetings` table already existed; what was
-- missing was a public page a lead can book from, availability to offer, and a
-- record tying the guest to the contact/meeting the booking sync understands.
--
--   booking_links  one row per shareable link: slug (public URL), duration,
--                  buffer, weekly availability window and host.
--   bookings       one row per booked slot, anchored on the meeting it created.
--
-- Tenant-scoped: FORCE RLS with the fail-closed tenant_isolation policy (0039 /
-- 0148 shape). `booking_links` additionally carries a SELECT-only public lookup
-- arm keyed on `app.booking_lookup_slug` (0122 / 0132 shape): an anonymous
-- visitor knows only the slug, so the lookup must be able to read exactly the
-- one active link that slug names before any tenant context exists. The arm
-- matches at most that row and nothing else, and the GUC is reset on every
-- pooled checkout (lib/db/pool.ts, lib/db/request-connection.ts).
--
-- `bookings_host_start_confirmed_unique` is the hard anti-double-booking
-- guarantee: a partial unique index on (host_user_id, start_time) for confirmed
-- live rows. Two visitors racing for the same slot cannot both win, regardless
-- of what the availability read showed them.
--
-- All indexes are CONCURRENTLY (#3301 / check-migration-chain). Idempotent:
-- IF NOT EXISTS / DROP POLICY IF EXISTS on every statement.

CREATE TABLE IF NOT EXISTS "booking_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "host_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "host_name" text,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "description" text,
  "duration_minutes" integer NOT NULL DEFAULT 30,
  "buffer_minutes" integer NOT NULL DEFAULT 0,
  "timezone" text NOT NULL DEFAULT 'UTC',
  "availability" jsonb NOT NULL,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "deleted_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz DEFAULT now(),
  "deleted_at" timestamptz
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bookings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "booking_link_id" uuid NOT NULL REFERENCES "booking_links"("id") ON DELETE cascade,
  "host_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "contact_id" uuid REFERENCES "contacts"("id") ON DELETE set null,
  "meeting_id" uuid REFERENCES "meetings"("id") ON DELETE set null,
  "guest_name" text NOT NULL,
  "guest_email" text NOT NULL,
  "guest_phone" text,
  "guest_timezone" text NOT NULL DEFAULT 'UTC',
  "notes" text,
  "start_time" timestamptz NOT NULL,
  "end_time" timestamptz NOT NULL,
  "status" text NOT NULL DEFAULT 'confirmed',
  "source" text NOT NULL DEFAULT 'public_page',
  "created_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "deleted_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz DEFAULT now(),
  "deleted_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_booking_links_tenant" ON "booking_links" ("tenant_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_booking_links_host" ON "booking_links" ("tenant_id", "host_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "booking_links_slug_unique_live" ON "booking_links" ("slug") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_booking_links_active" ON "booking_links" ("id") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bookings_tenant" ON "bookings" ("tenant_id");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bookings_link_start" ON "bookings" ("booking_link_id", "start_time");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bookings_host_start" ON "bookings" ("host_user_id", "start_time");
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bookings_contact" ON "bookings" ("contact_id");
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bookings_host_start_confirmed_unique" ON "bookings" ("host_user_id", "start_time") WHERE "status" = 'confirmed' AND "deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_bookings_active" ON "bookings" ("id") WHERE "deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "booking_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "booking_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "booking_links";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "booking_links"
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
DROP POLICY IF EXISTS "booking_links_public_slug_lookup" ON "booking_links";
--> statement-breakpoint
CREATE POLICY "booking_links_public_slug_lookup" ON "booking_links"
  AS PERMISSIVE
  FOR SELECT
  USING (
    slug = NULLIF(current_setting('app.booking_lookup_slug', true), '')
    AND is_active = true
    AND deleted_at IS NULL
  );
--> statement-breakpoint
ALTER TABLE "bookings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bookings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "bookings";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bookings"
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
