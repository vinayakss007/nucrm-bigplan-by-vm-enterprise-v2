/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The label every rendering of the in-product SOC 2 report must carry. Kept
 * apart from lib/compliance/soc2.ts (which imports the database) so client
 * components can import it.
 */
export const SOC2_DISCLAIMER =
  'Self-assessment, not a SOC 2 attestation. Generated automatically from workspace data and platform configuration; ' +
  'controls marked "not evaluated" need manual review.';
