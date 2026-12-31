/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * Forced 2FA enrollment. A workspace whose login policy requires 2FA gives a
 * user without TOTP a session that reaches only this page and the enrollment
 * APIs (lib/auth/two-factor-enrollment.ts). The tenant shell is out of reach
 * for that session, so this page stands alone under /auth. Once the code is
 * confirmed, the enrollment session is signed out and the user signs in again
 * with password + code, which yields a normal session.
 */
import { useState } from 'react';
import Image from 'next/image';
import { Loader2, LogOut, ShieldCheck } from 'lucide-react';
import { fetchJsonSafe } from '@/lib/fetch-json';

interface SetupData { secret: string; qr_code: string; backup_codes?: string[] }

export default function TwoFactorSetupPage() {
  const [setup, setSetup] = useState<SetupData | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const signOut = async (to: string) => {
    await fetchJsonSafe('/api/auth/logout', { method: 'POST' });
    window.location.href = to;
  };

  const start = async () => {
    setBusy(true);
    setError('');
    const result = await fetchJsonSafe<SetupData>('/api/tenant/2fa/setup', { method: 'POST' });
    setBusy(false);
    if (result.status === 'ok' && result.data) setSetup(result.data);
    else if (result.status === 'error') setError(result.message || 'Could not start 2FA setup');
  };

  const verify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setBusy(true);
    setError('');
    const result = await fetchJsonSafe('/api/tenant/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ totp_code: code }),
    });
    if (result.status === 'ok') {
      await signOut('/auth/login?notice=2fa_enrolled');
      return;
    }
    setBusy(false);
    if (result.status === 'error') setError(result.message || 'Invalid code');
  };

  return (
    <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-8 space-y-4">
        <div className="text-center">
          <ShieldCheck className="w-10 h-10 mx-auto text-violet-600" />
          <h1 className="text-xl font-bold mt-3">Set up two-factor authentication</h1>
          <p className="text-sm text-muted-foreground mt-2">
            Your workspace requires 2FA. Set it up to continue.
          </p>
        </div>

        {!setup ? (
          <button type="button" onClick={start} disabled={busy}
            className="w-full py-3 rounded-xl bg-violet-600 text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}Start setup
          </button>
        ) : (
          <form method="post" onSubmit={verify} className="space-y-4">
            <p className="text-sm">Scan this code with your authenticator app, or enter the key by hand.</p>
            {setup.qr_code.startsWith('data:image') && (
              <Image src={setup.qr_code} alt="QR code for 2FA setup" width={192} height={192} unoptimized className="w-48 h-48 mx-auto" />
            )}
            <p className="text-xs font-mono break-all text-center">{setup.secret}</p>
            {setup.backup_codes && setup.backup_codes.length > 0 && (
              <div className="text-xs">
                <p className="font-medium mb-1">Backup codes (save them now, they are shown once):</p>
                <ul className="grid grid-cols-2 gap-1 font-mono">
                  {setup.backup_codes.map((c) => <li key={c}>{c}</li>)}
                </ul>
              </div>
            )}
            <label htmlFor="two-factor-setup-code" className="block text-sm font-medium">6-digit code</label>
            <input id="two-factor-setup-code" name="totp_code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={(e) => setCode(e.target.value.trim())}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent text-sm" />
            <button type="submit" disabled={busy}
              className="w-full py-3 rounded-xl bg-violet-600 text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}Turn on 2FA
            </button>
          </form>
        )}

        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

        <button type="button" onClick={() => signOut('/auth/login')}
          className="w-full text-sm text-muted-foreground flex items-center justify-center gap-1.5">
          <LogOut className="w-4 h-4" />Sign out
        </button>
      </div>
    </div>
  );
}
