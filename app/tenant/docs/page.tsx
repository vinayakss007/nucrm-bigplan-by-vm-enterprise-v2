/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { redirect } from 'next/navigation';

/**
 * #4707: one home for documentation.
 *
 * This page kept a second, hand-maintained API endpoint list while the full
 * viewer at /docs already carries the developer section (and /api-docs, the
 * interactive reference, is linked from it). The old URL redirects instead of
 * dead-ending links, and the sidebar now opens the viewer directly.
 */
export default function TenantDocsPage() {
  redirect('/docs');
}
