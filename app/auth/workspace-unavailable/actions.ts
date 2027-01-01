/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentUserForToken, hashToken } from '@/lib/auth/session';
import { requestContext } from '@/lib/tenant/request-context';
import { switchToWorkspace } from '@/lib/tenant/workspace-unavailable';
import { WORKSPACE_UNAVAILABLE_PATH } from '@/lib/tenant/workspace-lock';
import { logError } from '@/lib/errors-server';

/**
 * Switch the signed-in user to another of their workspaces, from the
 * "workspace unavailable" page. The target must be an active membership of a
 * workspace that is not suspended, cancelled or deleted (switchToWorkspace).
 */
export async function switchWorkspaceAction(formData: FormData): Promise<void> {
  const token = (await cookies()).get('nucrm_session')?.value;
  const user = token ? await getCurrentUserForToken(token) : null;
  if (!token || !user) redirect('/auth/login');

  const switched = await switchToWorkspace(user.id, String(formData.get('tenant_id') ?? ''));
  if (!switched) redirect(WORKSPACE_UNAVAILABLE_PATH);

  // requireAuth caches the resolved workspace per session token for up to five
  // minutes; drop it so the API follows the switch at once, like the pages do.
  await requestContext.invalidate(await hashToken(token))
    .catch((error: unknown) => void logError({ error, context: 'workspace-unavailable: invalidate auth cache', level: 'warning' }));
  redirect('/tenant/dashboard');
}
