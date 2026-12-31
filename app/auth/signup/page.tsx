/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { Logo } from '@/components/marketing/logo';
import { useRouter } from 'next/navigation';
import { Loader2, Eye, EyeOff, Mail, Lock, User, Building2,
  CheckCircle, ArrowRight, Shield, LayoutTemplate, Upload, Users
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useFormValidation } from '@/lib/hooks/use-form-validation';
import { track } from '@/lib/analytics/client';
import { fetchJsonOrThrow, fetchJsonSafe } from '@/lib/fetch-json';
import { DEFAULT_TRIAL_DAYS } from '@/lib/billing/trial';

// Signup starts a trial (see lib/billing/trial.ts); it is not a free plan.
const TRIAL_COPY = `${DEFAULT_TRIAL_DAYS}-day free trial. No credit card required.`;

function getPasswordStrength(password: string): { level: 'weak' | 'medium' | 'strong'; score: number } {
  let score = 0;
  if (password.length >= 12) score++;
  if (password.length >= 14) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[!@#$%^&*(),.?":{}|<>]/.test(password)) score++;

  if (score <= 2) return { level: 'weak', score };
  if (score <= 3) return { level: 'medium', score };
  return { level: 'strong', score };
}

const strengthColors = {
  weak: 'bg-red-500',
  medium: 'bg-amber-500',
  strong: 'bg-emerald-500',
};

const strengthLabels = {
  weak: 'Weak',
  medium: 'Medium',
  strong: 'Strong',
};

const validationRules = {
  workspace_name: {
    // Optional: left blank, the server names it "<First name>'s Workspace".
    custom: (v: string) => (v.trim() && v.trim().length < 2 ? 'Must be at least 2 characters' : null),
  },
  full_name: {
    required: true,
    minLength: 2,
  },
  email: {
    required: true,
    pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  },
  password: {
    required: true,
    minLength: 12,
  },
};

export default function SignupPage() {
  const router = useRouter();
  const [workspaceName, setWorkspaceName] = useState('');
  // '' = General (default Sales Pipeline). Marketing pages deep-link with
  // ?template=<slug> (or ?industry=), e.g. /auth/signup?template=real-estate.
  const [template, setTemplate] = useState('');
  const [templateOptions, setTemplateOptions] = useState<Array<{ slug: string; name: string }>>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  // Client-side validation messages; API/connection errors come from the mutation.
  const [error, setError] = useState('');
  const { errors, touched, validate, touch, validateAll } = useFormValidation(validationRules);

  const passwordStrength = getPasswordStrength(password);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    const fromUrl = (params.get('template') ?? params.get('industry') ?? '').toLowerCase().replace(/-/g, '_');
    // A failed or refused read leaves the dropdown at General only; signup still works.
    void fetchJsonSafe<{ data?: Array<{ slug: string; name: string }> }>('/api/public/templates', { signal: controller.signal })
      .then((res) => {
        if (res.status !== 'ok') return;
        const list = res.data.data ?? [];
        setTemplateOptions(list);
        if (fromUrl && list.some((t) => t.slug === fromUrl)) setTemplate(fromUrl);
      });
    return () => controller.abort();
  }, []);

  // #1328: signup POST via useMutation (was raw fetch + useState loading).
  const signupMutation = useMutation({
    mutationFn: async () => {
      // #3408: the canonical client throws on a refused signup with the
      // server's message, and reports a network failure as a connection error —
      // the UI cannot proceed as if the workspace was created.
      return fetchJsonOrThrow('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email,
          password,
          full_name: name,
          workspace_name: workspaceName.trim() || undefined,
          template: template || undefined,
        }),
      }).catch((err: unknown) => {
        if (err instanceof Error && /Network error/.test(err.message)) {
          throw new Error('Connection error. Please try again.');
        }
        throw err;
      });
    },
    onSuccess: () => {
      track('signup', { method: 'password' });
      toast.success('Workspace created! Welcome to NuCRM.');
      // Navigate immediately — the old 1500ms timer plus the heavy first
      // dashboard load left users staring at a spinner for up to a minute
      // (looked broken; retries minted duplicate workspaces). The toast
      // survives navigation; onboarding has its own skeleton.
      router.push('/tenant/dashboard');
    },
  });
  const loading = signupMutation.isPending;
  const apiError = signupMutation.isError ? signupMutation.error.message : '';

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!agreedToTerms) {
      setError('Please agree to the Terms of Service');
      return;
    }
    setError('');
    const values = {
      workspace_name: workspaceName,
      full_name: name,
      email,
      password,
    };
    if (!validateAll(values)) return;
    signupMutation.mutate();
  }


  return (
    <div className="min-h-dvh flex">
      {/* Left branding panel - hidden on mobile */}
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden bg-slate-50">
        <div className="relative z-10 flex flex-col p-12 xl:p-16 w-full">
          <div className="flex items-center gap-3">
            <Logo size={40} tone="on-light" />
          </div>
          <div className="my-auto py-12 max-w-md">
            <h1 className="text-3xl xl:text-4xl font-extrabold text-slate-900 leading-tight mb-4">
              Start closing deals<br />faster today
            </h1>
            <p className="text-lg text-slate-500 leading-relaxed">
              Set up your workspace in under 2 minutes. {TRIAL_COPY}
            </p>

            <ul className="mt-10 space-y-4">
              {[
                { icon: LayoutTemplate, text: 'Industry templates for your pipeline' },
                { icon: Upload, text: 'Import contacts and companies from CSV' },
                { icon: Users, text: 'Invite your team and set roles' },
                { icon: Shield, text: 'Enterprise-grade from day one' },
              ].map((item) => (
                <li key={item.text} className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#f3e7d6] flex items-center justify-center">
                    <item.icon className="w-4 h-4 text-[#a94f32]" />
                  </div>
                  <span className="text-sm font-medium text-slate-600">{item.text}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>


      {/* Right form panel */}
      <div className="w-full lg:w-1/2 flex items-center justify-center p-4 sm:p-8 bg-white relative overflow-y-auto">
        <div className="w-full max-w-md relative z-10 py-8">
          {/* Mobile logo */}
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
              <h1 className="text-2xl font-extrabold text-slate-900">Create your workspace</h1>
              <p className="text-sm text-slate-500 mt-2">{TRIAL_COPY}</p>
            </div>

            {/* Error banner */}
            {(error || apiError) && (
              <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3">
                <div className="w-5 h-5 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <span className="text-red-600 text-xs font-bold">!</span>
                </div>
                <p className="text-sm font-medium text-red-700">{error || apiError}</p>
              </div>
            )}


            <form method="post" onSubmit={handleSubmit} className="space-y-5">
              {/* Workspace name */}
              <div>
                <label htmlFor="signup-workspace-name" className="block text-sm font-semibold text-slate-700 mb-2">
                  Workspace name <span className="font-normal text-slate-600">(optional)</span>
                </label>
                <div className="relative">
                  <Building2 className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="signup-workspace-name"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    onBlur={() => touch('workspace_name') && validate('workspace_name', workspaceName)}
                    placeholder="Acme Corp"
                    aria-invalid={!!errors.workspace_name}
                    aria-describedby={errors.workspace_name ? 'workspace-error' : undefined}
                    className={`w-full pl-11 pr-4 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.workspace_name && touched.workspace_name
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                </div>
                {errors.workspace_name && touched.workspace_name && (
                  <p id="workspace-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.workspace_name}</p>
                )}
              </div>

              {/* Template */}
              <div>
                <label htmlFor="signup-template" className="block text-sm font-semibold text-slate-700 mb-2">
                  Start from a template <span className="font-normal text-slate-600">(optional)</span>
                </label>
                <select
                  id="signup-template"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                  className="w-full px-4 py-3.5 rounded-xl border border-slate-200 bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:border-[#a94f32] focus:ring-[#a94f32]/20 min-h-[44px]"
                >
                  <option value="">General (default sales pipeline)</option>
                  {templateOptions.map((t) => (
                    <option key={t.slug} value={t.slug}>{t.name}</option>
                  ))}
                </select>
              </div>

              {/* Full name */}
              <div>
                <label htmlFor="signup-full-name" className="block text-sm font-semibold text-slate-700 mb-2">Full name</label>
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="signup-full-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => touch('full_name') && validate('full_name', name)}
                    required
                    placeholder="Jane Smith"
                    aria-invalid={!!errors.full_name}
                    aria-describedby={errors.full_name ? 'name-error' : undefined}
                    className={`w-full pl-11 pr-4 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.full_name && touched.full_name
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                </div>
                {errors.full_name && touched.full_name && (
                  <p id="name-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.full_name}</p>
                )}
              </div>


              {/* Email */}
              <div>
                <label htmlFor="signup-email" className="block text-sm font-semibold text-slate-700 mb-2">Work email</label>
                <div className="relative">
                  <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="signup-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={() => touch('email') && validate('email', email)}
                    required
                    placeholder="jane@company.com"
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? 'signup-email-error' : undefined}
                    className={`w-full pl-11 pr-4 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.email && touched.email
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                </div>
                {errors.email && touched.email && (
                  <p id="signup-email-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.email}</p>
                )}
              </div>

              {/* Password */}
              <div>
                <label htmlFor="signup-password" className="block text-sm font-semibold text-slate-700 mb-2">Password</label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    id="signup-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={() => touch('password') && validate('password', password)}
                    required
                    minLength={12}
                    placeholder="Create a strong password"
                    aria-invalid={!!errors.password}
                    aria-describedby={errors.password ? 'signup-password-error' : undefined}
                    className={`w-full pl-11 pr-12 py-3.5 rounded-xl border bg-white text-sm font-medium focus:outline-none focus:ring-2 placeholder:text-slate-400 transition-all min-h-[44px] ${
                      errors.password && touched.password
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-slate-200 focus:border-[#a94f32] focus:ring-[#a94f32]/20'
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-600 hover:text-slate-800 hover:bg-slate-100 transition-all min-w-[44px] min-h-[44px] flex items-center justify-center"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password && touched.password && (
                  <p id="signup-password-error" className="mt-1.5 text-xs text-red-600" role="alert">{errors.password}</p>
                )}


                {/* Password strength indicator */}
                {password.length > 0 && (
                  <div className="mt-3">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-medium text-slate-500">Password strength</span>
                      <span className={`text-xs font-bold ${
                        passwordStrength.level === 'weak' ? 'text-red-500' :
                        passwordStrength.level === 'medium' ? 'text-amber-500' : 'text-emerald-500'
                      }`}>
                        {strengthLabels[passwordStrength.level]}
                      </span>
                    </div>
                    <div className="flex gap-1.5">
                      {[1, 2, 3].map((bar) => (
                        <div
                          key={bar}
                          className={`h-1.5 flex-1 rounded-full transition-all duration-300 ${
                            bar <= (passwordStrength.level === 'weak' ? 1 : passwordStrength.level === 'medium' ? 2 : 3)
                              ? strengthColors[passwordStrength.level]
                              : 'bg-slate-200'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Terms checkbox */}
              <div className="flex items-start gap-3 pt-1">
                <div className="relative flex items-center justify-center min-w-[20px] min-h-[20px] mt-0.5">
                  <input
                    id="terms"
                    type="checkbox"
                    required
                    checked={agreedToTerms}
                    onChange={(e) => setAgreedToTerms(e.target.checked)}
                    aria-describedby={agreedToTerms ? undefined : 'terms-hint'}
                    className="w-5 h-5 cursor-pointer accent-[#a94f32] [color-scheme:light] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a94f32] focus-visible:ring-offset-2"
                  />
                </div>
                <label htmlFor="terms" className="text-sm text-slate-600 leading-relaxed cursor-pointer">
                  I agree to the{' '}
                  <Link href="/legal/terms" onClick={(e) => e.stopPropagation()} className="text-[#a94f32] font-medium hover:text-[#743e2b] hover:underline">Terms of Service</Link>
                  {', '}
                  <Link href="/legal/privacy" onClick={(e) => e.stopPropagation()} className="text-[#a94f32] font-medium hover:text-[#743e2b] hover:underline">Privacy Policy</Link>
                  {' '}and{' '}
                  <Link href="/legal/refunds" onClick={(e) => e.stopPropagation()} className="text-[#a94f32] font-medium hover:text-[#743e2b] hover:underline">Refund Policy</Link>
                </label>
              </div>


              {/* Submit button */}
              <div>
                <button
                  type="submit"
                  disabled={loading || !agreedToTerms}
                  className="w-full py-3.5 bg-[#a94f32] text-white rounded-xl text-sm font-bold hover:bg-[#743e2b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#a94f32] focus-visible:ring-offset-2 disabled:bg-[#efe1d2] disabled:text-[#743e2b] disabled:cursor-not-allowed transition-all duration-200 flex items-center justify-center gap-2.5 min-h-[44px]"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Creating workspace...
                    </>
                  ) : (
                    <>
                      Create workspace
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
                {!agreedToTerms && (
                  <p id="terms-hint" className="mt-2 text-center text-xs text-slate-600">Accept the terms to continue</p>
                )}
              </div>
            </form>

            <div className="mt-8 pt-6 border-t border-slate-100">
              <p className="text-center text-sm text-slate-500">
                Already have an account?{' '}
                <Link href="/auth/login" className="text-[#a94f32] font-semibold hover:text-[#743e2b] transition-colors">
                  Sign in
                </Link>
              </p>
            </div>
          </div>

          {/* Trust indicators */}
          <div className="mt-8 flex items-center justify-center gap-6 text-xs text-slate-600">
            <div className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" />
              <span>Encrypted in transit</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>No credit card required</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
