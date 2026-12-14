/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { createHash } from 'crypto';

/**
 * #4498: bearer credentials are stored as SHA-256 hex digests, never raw —
 * the same shape `api_keys.key_hash` and `sessions.token_hash` already use.
 * High-entropy random tokens (OAuth access/refresh, authorization codes,
 * portal access tokens) need no salt or stretching: the digest is the lookup
 * key, and the GUCs that name a credential to RLS (`app.token_credential`,
 * `app.portal_lookup_token`) carry this digest too, because the policies
 * compare them against the stored column (0135/0136/0137, 0122).
 * Migration 0153 backfills existing rows with the matching SQL digest
 * (`encode(digest(x, 'sha256'), 'hex')` — identical output).
 */
export function hashTokenCredential(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}
