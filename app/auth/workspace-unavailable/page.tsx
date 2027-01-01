/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Zap, Ban, Archive, ArrowRightLeft, Building2, Mail } from 'lucide-react';
import { getCurrentUserForToken } from '@/lib/auth/session';
import { loadUnavailableWorkspaceView } from '@/lib/tenant/workspace-unavailable';
import { BRAND } from '@/lib/marketing/site';
import { switchWorkspaceAction } from './actions';
import SignOutButton from './sign-out-button';

export const dynamic = 'force-dynamic';

/**
 * Where the page lock (lib/tenant/context.ts) sends a user whose workspace is
 * suspended, cancelled or deleted. Same layout as /tenant/trial-expired; it
 * lives under /auth so the tenant layout and its lock do not wrap it.
 */
export default async function WorkspaceUnavailablePage() {
  const token = (await cookies()).get('nucrm_session')?.value;
  const user = token ? await getCurrentUserForToken(token) : null;
  if (!user) redirect('/auth/login');
  if (user.isSuperAdmin) redirect('/superadmin/dashboard');

  const { current, others } = await loadUnavailableWorkspaceView(user.id);
  if (!current) redirect('/auth/no-workspace');
  // Reached directly, or the workspace was restored: nothing to explain.
  if (current.lock !== 'suspended' && current.lock !== 'closed') redirect('/tenant/dashboard');

  const suspended = current.lock === 'suspended';

  return (
    <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
      <div className="w-full max-w-lg text-center">
        <div className="inline-flex items-center gap-2.5 mb-8">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center">
            <Zap className="w-6 h-6 text-white" strokeWidth={2.5} />
          </div>
          <span className="text-3xl font-bold bg-gradient-to-r from-violet-700 to-indigo-600 bg-clip-text text-transparent">NuCRM</span>
        </div>
        <div className="w-16 h-16 bg-red-100 dark:bg-red-950/30 rounded-full flex items-center justify-center mx-auto mb-6">
          {suspended ? <Ban className="w-8 h-8 text-red-600" /> : <Archive className="w-8 h-8 text-red-600" />}
        </div>
        <h1 className="text-2xl font-bold mb-3">
          {suspended ? 'This workspace is suspended' : 'This workspace is closed'}
        </h1>
        <p className="text-muted-foreground mb-8">
          {suspended
            ? <>You can&apos;t open <strong className="text-foreground">{current.name}</strong> while it is suspended. Ask the workspace owner or an admin to contact support to restore access.</>
            : <><strong className="text-foreground">{current.name}</strong> has been closed and can no longer be opened. If you think this is a mistake, ask the workspace owner or contact support.</>}
        </p>

        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 text-left">
          {others.length > 0 ? (
            <>
              <h2 className="text-sm font-semibold mb-3">Switch to another workspace</h2>
              <ul className="space-y-2">
                {others.map((w) => (
                  <li key={w.id}>
                    <form action={switchWorkspaceAction}>
                      <input type="hidden" name="tenant_id" value={w.id} />
                      <button type="submit"
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-border hover:bg-accent text-sm font-medium transition-colors">
                        <span className="flex items-center gap-2 min-w-0"><Building2 className="w-4 h-4 shrink-0" /><span className="truncate">{w.name}</span></span>
                        <ArrowRightLeft className="w-4 h-4 shrink-0 text-muted-foreground" />
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <h2 className="text-sm font-semibold mb-1">No other workspace</h2>
              <p className="text-sm text-muted-foreground">You aren&apos;t a member of another active workspace. If a teammate invites you to theirs, the invitation email has the link.</p>
            </>
          )}
          <a href={`mailto:${BRAND.support}`}
            className="mt-3 flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-border hover:bg-accent text-sm font-medium transition-colors">
            <Mail className="w-4 h-4" />Contact support
          </a>
          <SignOutButton />
        </div>
      </div>
    </div>
  );
}
