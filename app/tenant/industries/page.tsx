/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { redirect } from 'next/navigation';

/**
 * Industry templates have one home: the Settings rail entry
 * (`/tenant/settings/industry-templates`, listed in settings-config.ts).
 * This top-level twin rendered the same `/api/tenant/industry-templates`
 * list and was reachable from nowhere (#4618), so it now forwards instead of
 * being a second copy.
 */
export default function IndustriesRedirect() {
  redirect('/tenant/settings/industry-templates');
}
