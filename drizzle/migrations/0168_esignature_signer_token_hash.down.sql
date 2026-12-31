/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0168 down: restore 0123's signer credential arm (matching signers[*].token).
--
-- The data is NOT reverted: a SHA-256 digest cannot be turned back into the raw
-- token, so signers keep `tokenHash`. After this rollback, together with the
-- application rollback, every signing link mailed before it 404s; senders
-- must create the request again (the old resend re-mailed the stored raw token,
-- which no longer exists). Roll back only together with the application
-- release. Safe to re-run.
DO $$
BEGIN
  DROP POLICY IF EXISTS "signing_requests_signer_credential_lookup" ON "signing_requests";
  CREATE POLICY "signing_requests_signer_credential_lookup" ON "signing_requests"
    AS PERMISSIVE
    FOR SELECT
    USING (
      coalesce(NULLIF(current_setting('app.portal_lookup_token', true), ''), '') <> ''
      AND signers @> jsonb_build_array(
        jsonb_build_object('token', current_setting('app.portal_lookup_token', true))
      )
    );
END $$;
