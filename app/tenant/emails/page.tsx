/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { formatDateTimeShort } from '@/lib/utils';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Button } from '@/components/ui/button';
import toast from 'react-hot-toast';
import { Plus, Mail, Send } from 'lucide-react';
import { RecordPicker } from '@/components/tenant/record-picker';

interface EmailRecord {
  id: string;
  to: string;
  subject: string;
  status?: string;
  opened_at?: string;
  clicked_at?: string;
  sentAt?: string;
  createdAt: string;
}

// API list responses vary ({data} | {emails} | []); normalize.
interface EmailsResponse { data?: EmailRecord[] }

const EMAILS_QUERY = ['tenant', 'email', 'tracking'] as const;

export default function EmailsPage() {
  const queryClient = useQueryClient();
  const [showCompose, setShowCompose] = useState(false);
  const [form, setForm] = useState({ to: '', subject: '', body: '', contactId: '' });

  // #1328: list via TanStack Query. What this call used to do with its failure was decided
  // by a comment: "the tracking endpoint may 404 on older deploys; treat any error as an
  // empty list". `app/api/tenant/email/tracking/route.ts` is not older-deploy territory any
  // more — it answers today, and `api-url-has-handler-2822` fails CI if a page ever points
  // at a URL with nothing behind it. So the only way this read comes back empty-handed is a
  // live refusal, and "No emails sent yet" is not a fact the page is entitled to state on
  // the strength of one (#2829).
  const { data, isLoading: loading, error: emailsError, refetch: refetchEmails } = useApiQuery<EmailsResponse | EmailRecord[]>(
    EMAILS_QUERY,
    '/api/tenant/email/tracking',
    { retry: false },
  );
  const emails: EmailRecord[] = Array.isArray(data)
    ? data
    : data?.data ?? [];
  // #2872's two halves: a read that never arrived, and a refresh that refused while the
  // rows it was refreshing stayed in the cache. Sending a message invalidates EMAILS_QUERY,
  // so the second is the state the page is in on ordinary use.
  const failed = Boolean(emailsError) && !data;
  const stale = Boolean(emailsError) && Boolean(data);
  const reason = emailsError?.message || 'no response from the server';

  const sendEmail = useMutation({
    mutationFn: async () => {
      // #3408: canonical client throws on a refused send with the server's message.
      await fetchJsonOrThrow('/api/tenant/email/test-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: form.to, subject: form.subject, body: form.body, contact_id: form.contactId || undefined }),
      });
    },
    onSuccess: () => {
      toast.success('Email sent');
      setShowCompose(false);
      setForm({ to: '', subject: '', body: '', contactId: '' });
      queryClient.invalidateQueries({ queryKey: EMAILS_QUERY });
    },
    onError: (e: Error) => toast.error(e.message || 'Send failed'),
  });
  const sending = sendEmail.isPending;

  const handleSend = () => {
    if (!form.to.trim() || !form.subject.trim()) { toast.error('To and Subject required'); return; }
    sendEmail.mutate();
  };

  if (loading) return <div className="p-6 animate-pulse"><div className="h-8 bg-muted rounded w-48 mb-4" /><div className="space-y-3">{[1,2,3].map(i => <div key={i} className="h-12 bg-muted rounded" />)}</div></div>;

  return (
    <div className="p-6 space-y-6">
      <PageHeader icon={Mail} title="Emails"
        actions={<Button onClick={() => setShowCompose(true)}><Plus className="w-4 h-4 mr-2" />Compose</Button>}
      />

      {showCompose && (
        <div className="border rounded-lg p-4 space-y-3 bg-card">
          <h2 className="font-semibold">Compose Email</h2>
          <input aria-label="To (email) *" className="w-full border rounded px-3 py-2 bg-background" placeholder="To (email) *" value={form.to} onChange={e => setForm({...form, to: e.target.value})} />
          <div>
            <span className="block text-xs font-medium text-muted-foreground mb-1">Link to contact (optional)</span>
            <RecordPicker
              kind="contact"
              value={form.contactId}
              onChange={(id) => setForm({ ...form, contactId: id })}
              placeholder="Search contacts…"
            />
            <p className="text-[11px] text-muted-foreground mt-1">Links this email to the contact&apos;s timeline and sent-mail log.</p>
          </div>
          <input aria-label="Subject *" className="w-full border rounded px-3 py-2 bg-background" placeholder="Subject *" value={form.subject} onChange={e => setForm({...form, subject: e.target.value})} />
          <textarea aria-label="Body" className="w-full border rounded px-3 py-2 bg-background min-h-[120px]" placeholder="Body" value={form.body} onChange={e => setForm({...form, body: e.target.value})} />
          <div className="flex gap-2">
            <Button onClick={handleSend} disabled={sending}><Send className="w-4 h-4 mr-2" />{sending ? 'Sending...' : 'Send'}</Button>
            <Button variant="outline" onClick={() => setShowCompose(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh this list, so what is shown below is the last read: ${reason}. A message you just sent may not appear yet.`}
          onRetry={refetchEmails}
        />
      )}
      {emails.length === 0 ? (
        failed ? (
          <InlineErrorState message={`Failed to load your sent mail: ${reason}`} onRetry={refetchEmails} />
        ) : (
          <EmptyState icon={Mail} title="No emails sent yet" description="Emails you send to contacts are logged here." actionLabel="Compose your first email" onAction={() => setShowCompose(true)} />
        )
      ) : (
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead className="bg-muted/50">
              <tr><th className="text-left px-4 py-2 text-sm font-medium">To</th><th className="text-left px-4 py-2 text-sm font-medium">Subject</th><th className="text-left px-4 py-2 text-sm font-medium">Status</th><th className="text-left px-4 py-2 text-sm font-medium">Sent</th></tr>
            </thead>
            <tbody>
              {emails.map(e => (
                <tr key={e.id} className="border-t hover:bg-muted/30">
                  <td className="px-4 py-3 text-sm">{e.to}</td>
                  <td className="px-4 py-3 text-sm">{e.subject}</td>
                  <td className="px-4 py-3 text-sm">
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${e.opened_at ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                      {e.opened_at ? 'Opened' : e.status || 'Sent'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-muted-foreground">{formatDateTimeShort(e.sentAt || e.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
