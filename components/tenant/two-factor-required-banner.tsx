/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * #5303: while a workspace's "2FA required" grace period runs, members without
 * TOTP keep a full session. This banner tells them the deadline; after it the
 * next sign-in only reaches /auth/two-factor-setup. /api/tenant/me reports
 * two_factor_required(_by) (lib/auth/two-factor-policy.ts tenantTwoFactorStatus).
 * Dismissal is remembered per deadline, so a new deadline shows it again.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldAlert, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useApiQuery } from '@/lib/query/client';

/** TWO_FACTOR_SETUP_PATH in lib/auth/two-factor-enrollment.ts (not imported: it pulls next/server into the client bundle). */
const TWO_FACTOR_SETUP_PATH = '/auth/two-factor-setup';

interface MeTwoFactor {
  user_id?: string;
  two_factor_required?: boolean;
  two_factor_required_by?: string | null;
}

export function twoFactorBannerText(requiredBy: string | null | undefined, locale?: string): string {
  const when = requiredBy ? new Date(requiredBy) : null;
  if (!when || Number.isNaN(when.getTime())) return 'Your workspace requires two-factor sign-in.';
  return `Your workspace requires two-factor sign-in by ${when.toLocaleDateString(locale, { dateStyle: 'medium' })}.`;
}

export default function TwoFactorRequiredBanner() {
  const { data } = useApiQuery<MeTwoFactor>(['tenant', 'me'], '/api/tenant/me');
  const [dismissed, setDismissed] = useState(true);
  const key = data?.two_factor_required ? `two_factor_banner_dismissed_${data.user_id ?? ''}_${data.two_factor_required_by ?? 'now'}` : null;

  useEffect(() => {
    if (!key) return;
    setDismissed(localStorage.getItem(key) === 'true');
  }, [key]);

  if (!key || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    localStorage.setItem(key, 'true');
  };

  return (
    <Alert variant="warning" className="rounded-none border-x-0 border-t-0 py-2.5 shrink-0">
      <ShieldAlert className="w-4 h-4" />
      <AlertDescription className="flex items-center gap-3 text-xs font-medium">
        <span className="flex-1">
          {twoFactorBannerText(data?.two_factor_required_by)}{' '}
          <Link href={TWO_FACTOR_SETUP_PATH} className="font-semibold underline hover:opacity-70">Set it up now</Link>
        </span>
        <button type="button" onClick={dismiss} aria-label="Dismiss two-factor reminder" className="shrink-0 opacity-60 hover:opacity-100">
          <X className="w-3.5 h-3.5" />
        </button>
      </AlertDescription>
    </Alert>
  );
}
