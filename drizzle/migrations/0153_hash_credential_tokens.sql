/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0153: hash bearer credentials at rest (#4498).
--
-- oauth_tokens.access_token / refresh_token, oauth_codes.code and
-- portal_clients.access_token stored the raw bearer value. Any read of those
-- tables (backup leak, SQLi elsewhere, an over-privileged app role) yielded
-- directly replayable credentials — refresh tokens above all, since they are
-- long-lived. The application now stores SHA-256 hex digests
-- (lib/auth/token-hash.ts, hashTokenCredential) and hashes presented values
-- before lookup; the RLS arms that compare app.token_credential /
-- app.portal_lookup_token against these columns (0135/0136/0137, 0122) now
-- receive the digest, which is exactly what the queries bind.
--
-- This backfills existing rows with encode(digest(x, 'sha256'), 'hex') —
-- byte-identical to what the application computes — so outstanding
-- credentials keep working: a client presenting its raw token still matches,
-- because the server hashes before comparing. No session is invalidated.
--
-- The length guard makes a retry idempotent: every value minted by the app
-- today is a 36-char uuid, a digest is 64 chars, so already-hashed rows are
-- never double-hashed.
--
-- portal_clients is tenant-scoped, so its UPDATE runs per tenant with
-- app.current_tenant set inside the loop (the 0125 pattern the
-- migration-rls-dml guard accepts); the pre-auth credential tables carry no
-- tenant_id and are updated directly.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
UPDATE oauth_tokens
   SET access_token = encode(digest(access_token, 'sha256'), 'hex')
 WHERE access_token IS NOT NULL AND length(access_token) < 64;
--> statement-breakpoint
UPDATE oauth_tokens
   SET refresh_token = encode(digest(refresh_token, 'sha256'), 'hex')
 WHERE refresh_token IS NOT NULL AND length(refresh_token) < 64;
--> statement-breakpoint
UPDATE oauth_codes
   SET code = encode(digest(code, 'sha256'), 'hex')
 WHERE code IS NOT NULL AND length(code) < 64;
--> statement-breakpoint
DO $$
DECLARE
  t RECORD;
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  FOR t IN SELECT id FROM public.tenants LOOP
    PERFORM set_config('app.current_tenant', t.id::text, true);
    UPDATE portal_clients
       SET access_token = encode(digest(access_token, 'sha256'), 'hex')
     WHERE tenant_id = t.id
       AND access_token IS NOT NULL AND length(access_token) < 64;
  END LOOP;
END $$;
