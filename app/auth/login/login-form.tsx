/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect, type FormEvent } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/marketing/logo';
import { useSearchParams } from 'next/navigation';
import { Loader2, Eye, EyeOff, Mail, Lock, Shield, BarChart3,
  Users, CheckCircle, ArrowRight, X
} from 'lucide-react';
import toast from 'react-hot-toast';
import { clientLogWarn } from '@/lib/client-logger';
import { useFormValidation } from '@/lib/hooks/use-form-validation';
import { track } from '@/lib/analytics/client';
import { fetchJsonSafe } from '@/lib/fetch-json';

const validationRules = {
  email: {
    required: true,
    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
  password: {
    required: true,
    minLength: 1,
  },
};

export default function LoginForm() {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  // #4205: the login API can answer 200 with requires_2fa and NO session cookie.
  // Hold the challenge until a code has been verified; never navigate early.
  const [twoFactorEmail, setTwoFactorEmail] = useState<string | null>(null);
  const [totp, setTotp] = useState('');
  // SSO sign-in of a TOTP user: the IdP step is done and the server holds the
  // challenge in an httpOnly cookie; the code goes to /api/auth/sso/2fa.
  const [ssoChallenge, setSsoChallenge] = useState(false);
  const searchParams = useSearchParams();
  const { errors, touched, validate, touch, validateAll } = useFormValidation(validationRules);

  useEffect(() => {
    const errMsg = searchParams.get('error');
    if (errMsg) setError(errMsg);
    if (searchParams.get('notice') === '2fa_enrolled') toast.success('Two-factor authentication is on. Sign in with your password and a code.');
    if (searchParams.get('sso_2fa') === '1') {
      setSsoChallenge(true);
      setTwoFactorEmail('your single sign-on account');
    }
  }, [searchParams]);

  useEffect(() => {
    const saved = localStorage.getItem('nucrm_remember');
    if (saved) {
      try {
        const { email: savedEmail } = JSON.parse(saved);
        if (savedEmail) { setEmail(savedEmail); setRememberMe(true); }
      } catch (e) { clientLogWarn('login:remembered-email', 'remembered-email value unreadable, ignored', e); }
    }
  }, []);

  async function handleLogin(event?: FormEvent<HTMLFormElement>) {
    // #4204: native form submission (Enter from any field, mouse, keyboard
    // activation) is the single path; the button is type=submit.
    event?.preventDefault();
    const values = { email, password };
    if (!validateAll(values)) {
      return;
    }
    setLoading(true);
    setError('');

    // #3408: the canonical client distinguishes a refused login (server's
    // message) from a network failure, so neither is reported as a success.
    const result = await fetchJsonSafe<{ requires_2fa?: boolean; requires_2fa_enrollment?: boolean; email?: string; error?: string }>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password, remember_me: rememberMe }),
    });

    if (result.status === 'ok') {
      // A successful *credential* check is not a session. The API returns
      // `{ requires_2fa: true, email }` with no Set-Cookie until the code
      // is verified, so keep the user on this page.
      if (result.data?.requires_2fa) {
        setTwoFactorEmail(result.data.email ?? email);
        setTotp('');
        setError('');
        setLoading(false);
        return;
      }
      if (rememberMe) {
        localStorage.setItem('nucrm_remember', JSON.stringify({ email }));
      } else {
        localStorage.removeItem('nucrm_remember');
      }
      track('login', { method: 'password' });
      // The workspace requires 2FA and this account has none: the session
      // only reaches the setup page until TOTP is enrolled.
      if (result.data?.requires_2fa_enrollment) {
        window.location.href = '/auth/two-factor-setup';
        return;
      }
      toast.success('Welcome back!');
      setTimeout(() => {
        // #1267: intentional full reload after login — the session cookie was
        // just set, so we need middleware + all server components to re-run
        // under the authenticated session (client-side navigation would not).
        window.location.href = '/tenant/dashboard';
      }, 800);
    } else {
      setError(
        result.status === 'aborted'
          ? 'Connection error. Please try again.'
          : result.message || 'Invalid email or password',
      );
      setLoading(false);
    }
  }

  async function handleTwoFactor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = totp.trim();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setLoading(true);
    setError('');
    // #4205: the same endpoint verifies a TOTP or backup code and only then
    // establishes the session. A 401 here keeps the challenge visible.
    const result = await fetchJsonSafe<{ requires_2fa?: boolean; redirect?: string; error?: string }>(
      ssoChallenge ? '/api/auth/sso/2fa' : '/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(ssoChallenge
          ? { totp_token: code }
          : { email: twoFactorEmail, password, totp_token: code, remember_me: rememberMe }),
      },
    );
    if (result.status === 'ok' && !result.data?.requires_2fa) {
      track('login', { method: ssoChallenge ? 'sso_totp' : 'totp' });
      toast.success('Welcome back!');
      // The SSO endpoint answers a same-origin path it sanitised server-side.
      const next = result.data?.redirect ?? '';
      if (ssoChallenge && /^\/(?![/\\])/.test(next)) {
        setTimeout(() => { window.location.href = next; }, 800);
        return;
      }
      setTimeout(() => { window.location.href = '/tenant/dashboard'; }, 800);
      return;
    }
    // The SSO step expired (5 minutes) or was cleared: back to the sign-in form.
    if (ssoChallenge && result.status === 'error' && result.code === 'SSO_2FA_EXPIRED') {
      setSsoChallenge(false);
      setTwoFactorEmail(null);
    }
    setError(
      result.status === 'aborted' ? 'Connection error. Please try again.'
        : result.status === 'error' ? (result.message || 'Invalid verification code')
          : (result.data?.error || 'Invalid verification code'),
    );
    setTotp('');
    setLoading(false);
  }

  return (
    <div className="min-h-dvh flex">
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden bg-slate-50">
        <div className="relative z-10 flex flex-col justify-center gap-10 p-12 xl:p-16 w-full">
          <div>
            <div className="flex items-center gap-3 mb-12">
              <Logo size={40} tone="on-light" />
            </div>
            <h1 className="text-3xl xl:text-4xl font-extrabold text-slate-900 leading-tight mb-4">
              Welcome back to your<br />revenue command center
            </h1>
            <p className="text-lg text-slate-500 leading-relaxed max-w-md">
              Pick up right where you left off. Your pipeline, deals, and team insights are waiting.
            </p>
          </div>
          <div className="space-y-4">
            {[
              { icon: BarChart3, text: 'Real-time pipeline analytics' },
              { icon: Shield, text: 'Enterprise-grade security' },
              { icon: Users, text: 'Team collaboration built in' },
            ].map((item) => (
              <div key={item.text} className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-[#f3e7d6] flex items-center justify-center">
                  <item.icon className="w-4 h-4 text-[#a94f32]" />
                </div>
                <span className="text-sm font-medium text-slate-600">{item.text}</span>
              </div>
            ))}
          </div>
          <div className="p-6 bg-white rounded-2xl border border-slate-200 shadow-sm">
            <p className="text-sm font-semibold text-slate-900 mb-3">In your workspace</p>
            <ul className="space-y-2.5">
              {[
                'Contacts, companies and deals in one place',
                'Drag-and-drop pipeline board',
                'Tasks, follow-ups and meetings',
                'Quotes and invoices from a deal',
              ].map((text) => (
                <li key={text} className="flex items-center gap-2.5 text-sm text-slate-600">
                  <CheckCircle className="w-4 h-4 shrink-0 text-[#a94f32]" />
                  {text}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      <div className="w-full lg:w-1/2 flex items-center justify-center p-4 sm:p-8 bg-white relative">
        <div className="w-full max-w-md relative z-10">
          <div className="lg:hidden text-center mb-8">
            <div className="inline-flex items-center gap-2.5">
              <Logo size={40} tone="on-light" />
            </div>
          </div>
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900 transition-colors mb-4">
            ← Back to home
          </Link>
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl shadow-slate-200/50 p-5 sm:p-10">
            <div className="mb-8">
              <h1 className="text-2xl font-extrabold text-slate-900">Welcome back</h1>
              <p className="text-sm text-slate-500 mt-2">Sign in to your workspace to continue</p>
            </div>
            {error && (
              <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3">
                <div className="w-5 h-5 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <X className="w-3 h-3 text-red-600" />
                </div>
                <p className="text-sm font-medium text-red-700">{error}</p>
              </div>
            )}
            {twoFactorEmail ? (
              <form noValidate onSubmit={handleTwoFactor} className="space-y-5">
                <p className="text-sm text-slate-600">
                  Enter the 6-digit code for <span className="font-semibold text-slate-900">{twoFactorEmail}</span>.
                  You can also use a backup code.
                </p>
                <input
                  name="totp_token"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  placeholder="000000"
                  aria-label="Two-factor verification code"
                  value={totp}
                  onChange={(e) => setTotp(e.target.value)}
                  className="w-full px-4 py-3.5 rounded-xl border border-slate-200 bg-white text-sm font-medium tracking-widest focus:outline-none focus:ring-2 focus:border-[#a94f32] focus:ring-[#a94f32]/20 min-h-[44px]"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 bg-[#a94f32] text-white rounded-xl text-sm font-bold hover:bg-[#743e2b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a94f32] focus-visible:ring-offset-2 disabled:opacity-60 transition-all flex items-center justify-center gap-2.5 min-h-[44px]"
                >
                  {loading ? <><Loader2 className="w-4 h-4 animate-spin" /> Verifying...</> : 'Verify and sign in'}
                </button>
                <button
                  type="button"
                  onClick={() => { setTwoFactorEmail(null); setSsoChallenge(false); setTotp(''); setError(''); }}
                  className="w-full py-2 text-sm font-medium text-[#a94f32] hover:text-[#743e2b]"
                >
                  Back to sign in
                </button>
              </form>
            ) : (
            <form noValidate onSubmit={handleLogin} className="space-y-5">
              <div>
                <label htmlFor="login-email" className="block text-sm font-semibold text-slate-700 mb-2">Email address</label>
                <div className="relative">
                  <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={() => touch('email') && validate('email', email)}
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? 'email-error' : undefined}
                    className={`w-full pl-11 pr-4 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.email && touched.email
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                </div>
                {errors.email && touched.email && (
                  <p id="email-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.email}</p>
                )}
              </div>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label htmlFor="login-password" className="text-sm font-semibold text-slate-700">Password</label>
                  <Link href="/auth/forgot-password" className="text-xs font-medium text-[#a94f32] hover:text-[#743e2b] transition-colors">
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={() => touch('password') && validate('password', password)}
                    aria-invalid={!!errors.password}
                    aria-describedby={errors.password ? 'password-error' : undefined}
                    className={`w-full pl-11 pr-14 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.password && touched.password
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-lg text-slate-600 hover:text-slate-800 hover:bg-slate-100 transition-all flex items-center justify-center"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password && touched.password && (
                  <p id="password-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.password}</p>
                )}
              </div>
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    name="remember_me"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 cursor-pointer accent-[#a94f32] [color-scheme:light] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a94f32] focus-visible:ring-offset-2"
                  />
                  <span className="text-sm text-slate-600">Remember me</span>
                </label>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 bg-[#a94f32] text-white rounded-xl text-sm font-bold hover:bg-[#743e2b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a94f32] focus-visible:ring-offset-2 disabled:opacity-60 transition-all duration-200 flex items-center justify-center gap-2.5 min-h-[44px]"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Signing in...
                  </>
                ) : (
                  <>
                    Sign in
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
            )}
            <div className="mt-8 pt-6 border-t border-slate-100">
              <p className="text-center text-sm text-slate-500">
                Don&apos;t have an account?{' '}
                <Link href="/auth/signup" className="text-[#a94f32] font-semibold hover:text-[#743e2b] transition-colors">
                  Start a free trial
                </Link>
              </p>
            </div>
          </div>
          <div className="mt-8 flex items-center justify-center gap-6 text-xs text-slate-600">
            <div className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" />
              <span>Encrypted in transit</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>Two-factor sign-in</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
