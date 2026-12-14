/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { MessageSquare, Plus, Loader2, Send, ArrowUpRight, ArrowDownLeft, FileText } from 'lucide-react';
import { cn, formatDate } from '@/lib/utils';
import toast from 'react-hot-toast';
import { smsComposeSchema, validateForm } from '@/lib/validation/forms';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface SmsMessage {
  id: string;
  to: string;
  from: string;
  body: string;
  direction: string;
  status: string;
  templateId: string | null;
  createdAt: string;
}

interface SmsTemplate {
  id: string;
  name: string;
  body: string;
  variables: string[];
}

const STATUS_FILTERS = ['all', 'sent', 'delivered', 'failed', 'queued'] as const;

const statusColors: Record<string, string> = {
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400',
  delivered: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400',
  failed: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400',
  queued: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-950/40 dark:text-yellow-400',
};

export default function SmsPage() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<string>('all');
  const [showCompose, setShowCompose] = useState(false);
  const [useTemplate, setUseTemplate] = useState(false);
  const [form, setForm] = useState({
    to: '',
    body: '',
    templateId: '',
  });

  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  // #1328: reads via TanStack Query (were raw fetch + useEffect). status filter
  // is part of the messages key so each view refetches and caches.
  //
  // #2829: `messagesError` was bound and spent on `if (messagesError)
  // toast.error(...)` in the render body, so it re-fired on every render — and
  // because the four stat cards are all derived from `messages`, a refusal made
  // the inbox report Total 0 / Sent 0 / Delivered 0 / **Failed 0** above "No
  // messages found / Send your first SMS to get started". An outbound message
  // log that says nothing was sent, and nothing failed, is the worst kind of
  // all-clear: the operator concludes the campaign never went out.
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('status', filter);
  const { data: messagesData, isLoading: loading, error: messagesError, refetch: refetchMessages } = useApiQuery<{ data?: SmsMessage[] }>(
    ['tenant', 'sms', { filter }],
    `/api/tenant/sms?${params}`,
  );
  const messages: SmsMessage[] = messagesData?.data ?? [];
  // #2872: the templates read below already splits these two states (#2868); the
  // message read did not. TanStack Query keeps `messagesData` when a revalidation of a
  // read that already succeeded fails, and both the four stat cards and the table
  // branched on `messagesError` alone — so a refused reload (the send mutation's
  // invalidate, the filter chip's key change past `staleTime`, or the remount refetch)
  // dashed four counters that count the very rows still in hand and replaced the log
  // with the outage card. `filter` is part of the key, so a status view that has never
  // answered is a failure, not a stale read.
  const messagesFailed = Boolean(messagesError) && !messagesData;
  const messagesStale = Boolean(messagesError) && Boolean(messagesData);
  const messagesReason = messagesError?.message || 'no response from the server';

  // #2868: this read destructured only `data`. The page is not judged on its
  // message read — the compose dialog's "Use Template" picker is a second,
  // separate read, and when it refused its only entry was the placeholder,
  // which is the identical thing a tenant with no templates saved sees, with
  // no retry anywhere. An operator who had templates could not tell whether
  // they had lost them, and the one action the dialog was in was blocked
  // (`!form.templateId`) on a request that never answered.
  const { data: templatesData, error: templatesError, refetch: refetchTemplates } = useApiQuery<{ data?: SmsTemplate[] }>(
    ['tenant', 'sms', 'templates'],
    '/api/tenant/sms/templates',
  );
  const templates: SmsTemplate[] = templatesData?.data ?? [];
  const templatesFailed = Boolean(templatesError) && !templatesData;
  const templatesStale = Boolean(templatesError) && Boolean(templatesData);
  const templatesReason = templatesError?.message || 'no response from the server';

  const openCompose = () => {
    setForm({ to: '', body: '', templateId: '' });
    setUseTemplate(false);
    setShowCompose(true);
  };

  const sendSms = useMutation({
    mutationFn: async () => {
      // Preserve the #1342 behavior: strip spaces/parens/dashes and send the
      // normalized value to the API. The SMS API stores and forwards `to`
      // verbatim to the provider, so raw form input would otherwise reach
      // Twilio unchanged.
      const normalizedTo = form.to.replace(/[\s()-]/g, '');
      const payload: { to: string; templateId?: string; body?: string } = { to: normalizedTo };
      if (useTemplate && form.templateId) {
        payload.templateId = form.templateId;
      } else {
        payload.body = form.body;
      }
      // #3408: canonical client throws on a refused send with the server's message.
      await fetchJsonOrThrow('/api/tenant/sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      toast.success('SMS sent successfully');
      setShowCompose(false);
      queryClient.invalidateQueries({ queryKey: ['tenant', 'sms'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to send SMS'),
  });
  const sending = sendSms.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // Client-side validation via the shared zod schema. The schema applies the
    // same E.164-style phone rule (optional leading +, 7-15 digits) and the
    // body-or-template requirement before hitting the SMS API.
    const validation = validateForm(smsComposeSchema, {
      to: form.to,
      body: form.body,
      templateId: useTemplate ? form.templateId : undefined,
    });
    if (!validation.success) {
      const firstError =
        validation.errors._form ||
        Object.values(validation.errors)[0] ||
        'Please check the form and try again.';
      toast.error(firstError);
      return;
    }
    sendSms.mutate();
  };

  const stats = {
    total: messages.length,
    sent: messages.filter(m => m.status === 'sent').length,
    delivered: messages.filter(m => m.status === 'delivered').length,
    failed: messages.filter(m => m.status === 'failed').length,
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">SMS Inbox</h1>
          <p className="text-sm text-muted-foreground">Send and track SMS messages</p>
        </div>
        <button onClick={openCompose}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold">
          <Plus className="w-4 h-4" />Compose SMS
        </button>
      </div>

      {messagesStale && (
        <InlineErrorState
          message={`Could not refresh, so the message log and the counts below are the last read: ${messagesReason}. A message sent since this was fetched is in neither.`}
          onRetry={refetchMessages}
        />
      )}

      {/* Stats Cards — every number here is counted off `messages`, so an unread
          list renders unavailable rather than 0 (#2829). */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="admin-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Total Messages</p>
          <p className="text-2xl font-bold mt-1">{messagesFailed ? '—' : stats.total}</p>
        </div>
        <div className="admin-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Sent</p>
          <p className="text-2xl font-bold mt-1 text-blue-600">{messagesFailed ? '—' : stats.sent}</p>
        </div>
        <div className="admin-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Delivered</p>
          <p className="text-2xl font-bold mt-1 text-emerald-600">{messagesFailed ? '—' : stats.delivered}</p>
        </div>
        <div className="admin-card p-4">
          <p className="text-xs font-medium text-muted-foreground">Failed</p>
          <p className="text-2xl font-bold mt-1 text-red-600">{messagesFailed ? '—' : stats.failed}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-2 flex-wrap">
        {STATUS_FILTERS.map(s => (
          <button key={s} onClick={() => setFilter(s)}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
              filter === s ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent')}>
            {s === 'all' ? 'All' : s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      {/* Messages Table */}
      {loading ? (
        [...Array(4)].map((_, i) => <div key={i} className="h-14 bg-muted rounded-2xl animate-pulse" />)
      ) : messagesFailed ? (
        <InlineErrorState
          message={`Failed to load the message log: ${messagesReason}`}
          onRetry={refetchMessages}
        />
      ) : messages.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-2xl">
          <MessageSquare className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="font-medium">No messages found</p>
          <p className="text-sm text-muted-foreground mt-1">Send your first SMS to get started</p>
          <button onClick={openCompose} className="mt-4 flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold mx-auto">
            <Plus className="w-4 h-4" />Compose SMS
          </button>
        </div>
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                <th className="px-4 py-3 font-medium text-muted-foreground">Direction</th>
                <th className="px-4 py-3 font-medium text-muted-foreground">To/From</th>
                <th className="px-4 py-3 font-medium text-muted-foreground">Body</th>
                <th className="px-4 py-3 font-medium text-muted-foreground">Status</th>
                <th className="px-4 py-3 font-medium text-muted-foreground">Date</th>
              </tr>
            </thead>
            <tbody>
              {messages.map(m => (
                <tr key={m.id} className="border-b border-border last:border-0 hover:bg-accent/50">
                  <td className="px-4 py-3">
                    {m.direction === 'outbound' ? (
                      <span className="flex items-center gap-1 text-blue-600 text-xs font-medium">
                        <ArrowUpRight className="w-3.5 h-3.5" />Sent
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-emerald-600 text-xs font-medium">
                        <ArrowDownLeft className="w-3.5 h-3.5" />Received
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{m.direction === 'outbound' ? m.to : m.from}</td>
                  <td className="px-4 py-3 text-muted-foreground max-w-xs truncate">{m.body}</td>
                  <td className="px-4 py-3">
                    <span className={cn('text-xs font-bold px-2 py-0.5 rounded-full', statusColors[m.status] || 'bg-muted text-muted-foreground')}>
                      {m.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs">{formatDate(m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* Compose Modal */}
      <Dialog open={showCompose} onOpenChange={(open) => { if (!open) setShowCompose(false); }}>
        <DialogContent className="max-w-lg p-6 gap-0">
            <DialogHeader className="mb-4">
              <DialogTitle className="font-semibold text-lg">Compose SMS</DialogTitle>
            </DialogHeader>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label htmlFor="sms-phone-number" className="block text-xs font-medium text-muted-foreground mb-1">Phone Number *</label>
                <input id="sms-phone-number" value={form.to} onChange={e => setForm(f => ({ ...f, to: e.target.value }))} required className={inp} placeholder="+1234567890" />
              </div>

              <div className="flex items-center gap-3">
                <button type="button" onClick={() => setUseTemplate(false)}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                    !useTemplate ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent')}>
                  <Send className="w-3 h-3 inline mr-1" />Direct Message
                </button>
                <button type="button" onClick={() => setUseTemplate(true)}
                  className={cn('px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors',
                    useTemplate ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent')}>
                  <FileText className="w-3 h-3 inline mr-1" />Use Template
                </button>
              </div>

              {useTemplate ? (
                <div>
                  <label htmlFor="sms-template" className="block text-xs font-medium text-muted-foreground mb-1">Template *</label>
                  {templatesFailed ? (
                    <InlineErrorState
                      message={`Failed to load the templates, so there is nothing to pick from — which is not the same as having none saved: ${templatesReason}. Switch to Direct Message to send free text, or try again.`}
                      onRetry={refetchTemplates}
                    />
                  ) : (
                    <>
                      {templatesStale && (
                        <InlineErrorState
                          className="mb-1.5"
                          message={`Could not refresh the templates, so the options below are the last read: ${templatesReason}`}
                          onRetry={refetchTemplates}
                        />
                      )}
                      <select id="sms-template" value={form.templateId} onChange={e => setForm(f => ({ ...f, templateId: e.target.value }))} required className={inp}>
                        <option value="">Select a template...</option>
                        {templates.map(t => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                      {templates.length === 0 && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          No SMS templates saved yet — use Direct Message to write one instead.
                        </p>
                      )}
                      {form.templateId && (
                        <p className="mt-2 text-xs text-muted-foreground p-2 bg-muted rounded-lg">
                          {templates.find(t => t.id === form.templateId)?.body}
                        </p>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div>
                  <label htmlFor="sms-message-body" className="block text-xs font-medium text-muted-foreground mb-1">Message Body *</label>
                  <textarea id="sms-message-body" rows={4} value={form.body} onChange={e => setForm(f => ({ ...f, body: e.target.value }))} required className={inp} placeholder="Type your message..." />
                </div>
              )}

              <div className="flex gap-2 justify-end pt-2">
                <button type="button" onClick={() => setShowCompose(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button>
                <button type="submit" disabled={sending || !form.to || (!useTemplate && !form.body) || (useTemplate && !form.templateId)}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold disabled:opacity-50">
                  {sending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Send SMS
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
