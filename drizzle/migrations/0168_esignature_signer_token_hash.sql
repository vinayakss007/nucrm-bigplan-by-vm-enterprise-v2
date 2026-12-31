/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0168: store e-signature signer tokens hashed.
--
-- Each built-in signer carried its raw bearer token in
-- signing_requests.signers[*].token (#1613). That token is the only credential
-- for /api/public/sign/[token], so any read of the table (a backup leak, SQLi
-- elsewhere, an over-privileged role) let the reader sign or decline as the
-- customer. The application now stores only the SHA-256 hex digest under
-- signers[*].tokenHash (lib/auth/token-hash.ts, the convention 0153 applied to
-- oauth and portal tokens), hashes a presented token before the lookup, and
-- passes the digest in app.portal_lookup_token.
--
-- The token lives inside a jsonb array element, not in a column, so the
-- "column" here is the element key: each element's `token` is replaced by
-- `tokenHash` = encode(digest(token, 'sha256'), 'hex'), byte-identical to what
-- the application computes, so every link already mailed keeps working. The
-- plaintext key is removed in the same UPDATE. Element order and every other
-- key (email, name, order, role, signedAt, declinedAt) are kept.
--
-- Idempotent: only rows with an element that still has a `token` key are
-- touched, and an element without one is copied as is. signing_requests is
-- tenant-scoped (tenant_isolation), so the UPDATE runs per tenant with
-- app.current_tenant set inside the loop (0153's shape, which the
-- migration-rls-dml guard accepts).
--
-- The 0123 credential arm `signing_requests_signer_credential_lookup` matched
-- on `token`; it is recreated to match `tokenHash`, otherwise unchanged:
-- SELECT only, behind the same GUC, fail-closed when the GUC is empty.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
DO $$
DECLARE
  t RECORD;
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  FOR t IN SELECT id FROM public.tenants LOOP
    PERFORM set_config('app.current_tenant', t.id::text, true);
    UPDATE signing_requests
       SET signers = (
         SELECT coalesce(jsonb_agg(
                  CASE
                    WHEN jsonb_typeof(e.elem) = 'object' AND e.elem ? 'token' THEN
                      CASE
                        WHEN coalesce(e.elem ->> 'token', '') <> '' THEN
                          (e.elem - 'token') || jsonb_build_object(
                            'tokenHash', encode(digest(e.elem ->> 'token', 'sha256'), 'hex'))
                        ELSE e.elem - 'token'
                      END
                    ELSE e.elem
                  END
                  ORDER BY e.ord), '[]'::jsonb)
           FROM jsonb_array_elements(signing_requests.signers) WITH ORDINALITY AS e(elem, ord)
       )
     WHERE tenant_id = t.id
       AND jsonb_typeof(signers) = 'array'
       AND jsonb_path_exists(signers, '$[*].token');
  END LOOP;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  DROP POLICY IF EXISTS "signing_requests_signer_credential_lookup" ON "signing_requests";
  CREATE POLICY "signing_requests_signer_credential_lookup" ON "signing_requests"
    AS PERMISSIVE
    FOR SELECT
    USING (
      coalesce(NULLIF(current_setting('app.portal_lookup_token', true), ''), '') <> ''
      AND signers @> jsonb_build_array(
        jsonb_build_object('tokenHash', current_setting('app.portal_lookup_token', true))
      )
    );
END $$;
