/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest } from 'next/server';
import { exchangeGmailCode, gmailProfile, gmailRedirectUri } from '@/lib/email-sync/google';
import { GMAIL_INTEGRATION_TYPE } from '@/lib/email-sync/service';
import { handleMailboxCallback } from '@/lib/email-sync/oauth-callback';
import { withApiRoute } from '@/lib/api/with-api-route';

/** GET /api/tenant/email-sync/google/callback (#4762) */
export const GET = withApiRoute((request: NextRequest) => handleMailboxCallback(request, {
  integrationType: GMAIL_INTEGRATION_TYPE,
  name: 'Gmail',
  connectedParam: 'gmail',
  exchange: exchangeGmailCode,
  profile: gmailProfile,
  redirectUri: gmailRedirectUri,
}));
