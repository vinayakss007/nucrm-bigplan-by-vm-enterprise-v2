/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { z } from 'zod';

// ── esignature/[id]/resend POST ──
// `email` picks one signer; without it every signer who has not answered yet is mailed.
export const esignatureResendBodySchema = z.object({
  email: z.string().trim().email().max(320).optional(),
});
