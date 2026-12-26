/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Mail, Loader2, CheckCircle, AlertTriangle, Send, ShieldX } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useApiQuery } from '@/lib/query/client';

export default function EmailSettingsPage() {
  const [testEmail, setTestEmail] = useState('');
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // Real provider state instead of a hardcoded green check.
  const { data: statusData, isLoading: statusLoading, error: statusError } = useApiQuery<{ data?: { configured: boolean; provider: string } }>(
    ['tenant', 'email', 'status'],
    '/api/tenant/email/status',
  );
  const providerStatus = statusData?.data;
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;

  // #1328: test-send via useMutation (was raw fetch + useState flags).
  // A 200 with {ok:false} is thrown so the error branch owns the 'fail' state.
  const testMutation = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on the API's 500 with the server's message.
      return fetchJsonOrThrow('/api/tenant/email/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testEmail }),
      });
    },
    onSuccess: () => toast.success('Test email sent!'),
    onError: (e: Error) => toast.error(e.message),
  });
  const testing = testMutation.isPending;
  const result = testMutation.isError ? 'fail' : testMutation.isSuccess ? 'ok' : null;

  const sendTest = () => {
    if (!testEmail) { toast.error('Enter email'); return; }
    testMutation.mutate();
  };

  const EMAIL_EVENTS = [
    { id:'invite', label:'Team Invitation', desc:'Sent when you invite a team member' },
    { id:'verify', label:'Email Verification', desc:'Sent on signup to verify email address' },
    { id:'reset',  label:'Password Reset', desc:'Sent when user requests password reset' },
    { id:'task_reminder', label:'Task Reminders', desc:'Daily email for overdue tasks' },
    { id:'deal_won', label:'Deal Won', desc:'Notification when a deal is won' },
  ];

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage email settings.</p>
    </div>
  );

  return (
    <div className="space-y-5 animate-fade-in">
      <div>
        <h1 className="text-lg font-bold flex items-center gap-2"><Mail className="w-5 h-5"/>Email Settings</h1>
        <p className="text-sm text-muted-foreground">Configure notifications and test your email delivery</p>
      </div>

      {/* Provider status */}
      <div className="admin-card p-4">
        <p className="text-sm font-semibold mb-3">Email Provider</p>
        <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-xl">
          <div className={`w-8 h-8 rounded-full flex items-center justify-center ${providerStatus?.configured ? 'bg-emerald-100 dark:bg-emerald-950/30' : 'bg-amber-100 dark:bg-amber-950/30'}`}>
            {statusLoading
              ? <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
              : providerStatus?.configured
                ? <CheckCircle className="w-4 h-4 text-emerald-600" />
                : <AlertTriangle className="w-4 h-4 text-amber-600" />}
          </div>
          <div>
            {statusError ? (
              <>
                <p className="text-sm font-medium text-amber-700 dark:text-amber-300">Provider status could not be read</p>
                <p className="text-xs text-muted-foreground">{statusError.message || 'No response from the server'}</p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium">
                  {statusLoading ? 'Checking email provider…' : providerStatus?.configured ? `Email provider configured (${providerStatus.provider})` : 'No email provider configured'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {providerStatus?.configured
                    ? 'Set via environment variables: RESEND_API_KEY or SMTP_HOST'
                    : 'Set RESEND_API_KEY or SMTP_HOST. Until then, production emails (invites, resets) cannot be delivered.'}
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Test email */}
      <div className="admin-card p-5 space-y-3">
        <p className="text-sm font-semibold">Test Email Delivery</p>
        <p className="text-xs text-muted-foreground">Send a test email to verify your provider is configured correctly.</p>
        <div className="flex gap-2">
          <input type="email" value={testEmail} onChange={e=>setTestEmail(e.target.value)}
            placeholder="test@example.com" className={inp + ' flex-1'} />
          <button onClick={sendTest} disabled={testing}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50 shrink-0 transition-colors">
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            {testing ? 'Sending...' : 'Send Test'}
          </button>
        </div>
        {result && (
          <p className={`text-sm flex items-center gap-2 ${result==='ok'?'text-emerald-600':'text-red-500'}`}>
            {result==='ok' ? <CheckCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {result==='ok' ? 'Test email delivered successfully!' : 'Email failed — check provider configuration'}
          </p>
        )}
      </div>

      {/* Email events */}
      <div className="admin-card overflow-hidden">
        <div className="px-5 py-3 border-b border-border">
          <p className="text-sm font-semibold">System Email Events</p>
          <p className="text-xs text-muted-foreground">Emails sent automatically by NuCRM</p>
        </div>
        <div className="divide-y divide-border">
          {EMAIL_EVENTS.map(ev => (
            <div key={ev.id} className="flex items-center gap-4 px-5 py-3.5">
              <div className="flex-1">
                <p className="text-sm font-medium">{ev.label}</p>
                <p className="text-xs text-muted-foreground">{ev.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
