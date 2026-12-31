/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, Suspense } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Logo } from '@/components/marketing/logo';
import { Eye, EyeOff, Loader2, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

function ResetPasswordContent() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token');
  const invalid = !token;

  // #1328: reset via useMutation (was raw fetch + useState loading flag).
  const resetMutation = useMutation({
    mutationFn: async () => {
      // #3408: a refused reset throws with the server's message, so onError
      // reports the real reason instead of a generic failure.
      return fetchJsonOrThrow<{ ok: boolean; requires_login?: boolean; requires_2fa_enrollment?: boolean; redirect?: string }>('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
    },
    onSuccess: (data) => {
      // #5302: 2FA accounts get no session from a reset; they sign in with the code.
      if (data?.requires_login) {
        toast.success('Password reset. Sign in with your new password and authenticator code.');
        router.push('/auth/login');
        return;
      }
      // The workspace requires 2FA and this account has none: the session only reaches setup.
      if (data?.requires_2fa_enrollment) {
        toast.success('Password reset. Your workspace requires two-factor sign-in; set it up now.');
        router.push('/auth/two-factor-setup');
        return;
      }
      toast.success('Password reset! Logging you in...');
      router.push('/tenant/dashboard');
      router.refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const loading = resetMutation.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) { toast.error('Passwords do not match'); return; }
    if (password.length < 12) { toast.error('Password must be at least 12 characters with uppercase, number, and special character'); return; }
    if (!/[A-Z]/.test(password)) { toast.error('Password must contain an uppercase letter'); return; }
    if (!/[0-9]/.test(password)) { toast.error('Password must contain a number'); return; }
    if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) { toast.error('Password must contain a special character'); return; }
    resetMutation.mutate();
  };

  const inp = "w-full px-3.5 py-2.5 rounded-xl border border-border bg-background text-sm font-medium focus:outline-none focus:ring-2 focus:ring-violet-500 placeholder:text-muted-foreground";

  if (invalid) return (
    <div className="min-h-dvh flex items-center justify-center p-4">
      <div className="text-center space-y-4">
        <AlertTriangle className="w-12 h-12 text-red-500 mx-auto" />
        <h1 className="text-xl font-bold">Invalid reset link</h1>
        <p className="text-muted-foreground text-sm">This link is invalid or has expired.</p>
        <Link href="/auth/forgot-password" className="inline-flex items-center px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-medium hover:bg-violet-700">
          Request new link
        </Link>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-slate-950 dark:via-slate-900 dark:to-violet-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2.5">
            <Logo size={40} tone="adaptive" />
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-800 p-5 sm:p-8">
          <h1 className="text-xl font-bold mb-2">Set new password</h1>
          <p className="text-sm text-muted-foreground mb-6">Choose a strong password with at least 12 characters, uppercase, number, and special character.</p>
          <form method="post" onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="reset-password" className="block text-sm font-medium mb-1.5">New Password</label>
              <div className="relative">
                <input id="reset-password" name="password" autoComplete="new-password" type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} required minLength={12} placeholder="12+ chars, uppercase, number, special" className={inp + ' pr-10'} />
                <button type="button" onClick={() => setShow(s => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground">{show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
              </div>
            </div>
            <div>
              <label htmlFor="reset-password-confirm" className="block text-sm font-medium mb-1.5">Confirm Password</label>
              <input id="reset-password-confirm" name="confirm_password" autoComplete="new-password" type={show ? 'text' : 'password'} value={confirm} onChange={e => setConfirm(e.target.value)} required placeholder="Repeat password" className={inp} />
            </div>
            {/* Password strength indicator */}
            <div className="space-y-1">
              <div className="flex gap-1">
                {[1,2,3,4].map(i => (
                  <div key={i} className={`h-1 flex-1 rounded-full transition-colors ${
                    password.length === 0 ? 'bg-muted' :
                    password.length < 12 && i <= 1 ? 'bg-red-400' :
                    password.length < 16 && i <= 2 ? 'bg-amber-400' :
                    password.length < 20 && i <= 3 ? 'bg-blue-400' :
                    'bg-emerald-400'
                  }`} />
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {password.length === 0 ? 'Enter a password' :
                 password.length < 12 || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[!@#$%^&*(),.?":{}|<>]/.test(password) ? 'Missing requirements' :
                 password.length < 16 ? 'Good' : 'Strong'}
              </p>
            </div>
            <button type="submit" disabled={loading || password !== confirm || password.length < 12 || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[!@#$%^&*(),.?":{}|<>]/.test(password)}
              className="w-full py-2.5 bg-gradient-to-r from-violet-600 to-indigo-600 text-white rounded-xl text-sm font-semibold hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-violet-500/25">
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              {loading ? 'Resetting...' : 'Reset Password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={
      <div className="min-h-dvh flex items-center justify-center p-4">
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-violet-600 mx-auto mb-4" />
          <p className="text-sm font-medium">Loading...</p>
        </div>
      </div>
    }>
      <ResetPasswordContent />
    </Suspense>
  );
}
