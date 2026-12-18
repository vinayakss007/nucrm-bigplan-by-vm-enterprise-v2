/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest } from 'next/server';
import { exchangeOutlookCode, outlookProfile, outlookRedirectUri } from '@/lib/email-sync/outlook';
import { OUTLOOK_MAIL_INTEGRATION_TYPE } from '@/lib/email-sync/service';
import { handleMailboxCallback } from '@/lib/email-sync/oauth-callback';
import { withApiRoute } from '@/lib/api/with-api-route';

/** GET /api/tenant/email-sync/outlook/callback (#4762) */
export const GET = withApiRoute((request: NextRequest) => handleMailboxCallback(request, {
  integrationType: OUTLOOK_MAIL_INTEGRATION_TYPE,
  name: 'Outlook',
  connectedParam: 'outlook',
  exchange: exchangeOutlookCode,
  profile: outlookProfile,
  redirectUri: outlookRedirectUri,
}));
