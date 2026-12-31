/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import { Activity, Phone, Mail, Video, CheckSquare, TrendingUp, MessageCircle, MessageSquare, Workflow } from 'lucide-react';
import { fetchJsonSafe, type FetchJsonResult } from '@/lib/fetch-json';
import type { ConversationChannel, ConversationEntry } from '@/lib/conversations/merge';
import { formatCurrency } from '@/lib/utils';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

type TimelinePayload = {
  data?: Record<string, unknown>[];
  activities?: Record<string, unknown>[];
  calls?: Record<string, unknown>[];
  meetings?: Record<string, unknown>[];
  tasks?: Record<string, unknown>[];
  deals?: Record<string, unknown>[];
};

const rows = (result: FetchJsonResult<TimelinePayload>, key: keyof TimelinePayload): Record<string, unknown>[] =>
  result.status === 'ok' ? (result.data[key] ?? result.data.data ?? []) : [];

interface TimelineEntry {
  id: string;
  type: 'activity' | 'call' | 'email' | 'meeting' | 'task' | 'deal';
  title: string;
  description?: string;
  created_at: string;
}

const CHANNEL_STYLE: Record<ConversationChannel, { icon: typeof Mail; color: string }> = {
  email: { icon: Mail, color: 'text-green-500 bg-green-50 dark:bg-green-950/20' },
  whatsapp: { icon: MessageCircle, color: 'text-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' },
  sms: { icon: MessageSquare, color: 'text-amber-500 bg-amber-50 dark:bg-amber-950/20' },
  call: { icon: Phone, color: 'text-amber-500 bg-amber-50 dark:bg-amber-950/20' },
  meeting: { icon: Video, color: 'text-blue-500 bg-blue-50 dark:bg-blue-950/20' },
  chat: { icon: MessageSquare, color: 'text-violet-500 bg-violet-50 dark:bg-violet-950/20' },
  sequence: { icon: Workflow, color: 'text-orange-500 bg-orange-50 dark:bg-orange-950/20' },
};

/**
 * Unified contact timeline — shows all interactions in one chronological view.
 * Fetches from multiple APIs and merges into a single stream.
 */
export default function ContactTimeline({ contactId }: { contactId: string }) {
  const workspaceCurrency = useWorkspaceCurrency(); // summary amounts in the workspace currency, not a literal $
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [conversation, setConversation] = useState<ConversationEntry[]>([]);
  const [conversationError, setConversationError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        // A refused feed used to be rewritten to `{ data: [] }` here, so a
        // partial outage rendered exactly the same "No interactions recorded
        // yet." as a genuinely quiet contact. Read each outcome separately.
        const [actRes, taskRes, dealRes, convRes] = await Promise.all([
          fetchJsonSafe<TimelinePayload>(`/api/tenant/activities?contact_id=${contactId}`, { signal }),
          // The tasks/deals routes ignore contact_id, so their rows are
          // narrowed on the contact below. Without that filter every contact's
          // timeline listed other customers' records.
          fetchJsonSafe<TimelinePayload>(`/api/tenant/tasks?contact_id=${contactId}&limit=200`, { signal }),
          fetchJsonSafe<TimelinePayload>(`/api/tenant/deals?contact_id=${contactId}&limit=200`, { signal }),
          fetchJsonSafe<{ data?: ConversationEntry[] }>(`/api/tenant/contacts/${contactId}/conversation?limit=20`, { signal }),
        ]);
        if (signal.aborted) return;
        setLoadError([actRes, taskRes, dealRes].some(r => r.status === 'error'));
        const conversationRows = convRes.status === 'ok' ? (convRes.data.data ?? []) : [];
        // The API promises the shape, but this list is rendered directly: drop
        // rows without an id or timestamp so a malformed payload cannot crash
        // the panel or print an Invalid Date.
        setConversation(Array.isArray(conversationRows) ? conversationRows.filter(m => m && m.id && m.occurredAt) : []);
        setConversationError(convRes.status === 'error');

        const activities: TimelineEntry[] = rows(actRes, 'activities').map((a) => ({
          id: a.id as string, type: 'activity' as const,
          title: (a.action ?? a.eventType ?? 'Activity') as string,
          description: a.description as string | undefined,
          created_at: (a.created_at ?? a.createdAt) as string,
        }));

        const taskEntries: TimelineEntry[] = rows(taskRes, 'tasks')
          .filter((t) => (t.contactId ?? t.contact_id) === contactId)
          .map((t) => ({
            id: t.id as string, type: 'task' as const,
            title: (t.title ?? 'Task') as string,
            description: `Status: ${t.status ?? 'pending'}`,
            created_at: (t.created_at ?? t.createdAt) as string,
          }));

        const dealEntries: TimelineEntry[] = rows(dealRes, 'deals')
          .filter((d) => (d.contactId ?? d.contact_id) === contactId)
          .map((d) => ({
            id: d.id as string, type: 'deal' as const,
            title: (d.title ?? 'Deal') as string,
            description: d.amount ? formatCurrency(Number(d.amount), workspaceCurrency) : undefined,
            created_at: (d.created_at ?? d.createdAt) as string,
          }));

        const merged = [...activities, ...taskEntries, ...dealEntries]
          .filter(e => e.created_at)
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
          .slice(0, 50);

        setEntries(merged);
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
        // non-critical
      } finally {
        if (signal.aborted) return;
        setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [contactId, workspaceCurrency]);

  const typeConfig = {
    activity: { icon: Activity, color: 'text-blue-500 bg-blue-50 dark:bg-blue-950/20' },
    call: { icon: Phone, color: 'text-amber-500 bg-amber-50 dark:bg-amber-950/20' },
    email: { icon: Mail, color: 'text-green-500 bg-green-50 dark:bg-green-950/20' },
    meeting: { icon: Video, color: 'text-violet-500 bg-violet-50 dark:bg-violet-950/20' },
    task: { icon: CheckSquare, color: 'text-orange-500 bg-orange-50 dark:bg-orange-950/20' },
    deal: { icon: TrendingUp, color: 'text-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' },
  };

  if (loading) return <div className="animate-pulse space-y-3">{[1,2,3,4].map(i => <div key={i} className="h-12 bg-muted rounded" />)}</div>;

  if (entries.length === 0 && conversation.length === 0) return (
    <div className="space-y-1">
      <p className={`text-sm py-4 ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>
        {loadError ? 'Interactions could not be loaded, so this timeline may be incomplete. Reload the page to try again.' : 'No interactions recorded yet.'}
      </p>
      {conversationError && (
        <p className="text-xs py-1 text-amber-700 dark:text-amber-300" role="alert">Conversations could not be loaded.</p>
      )}
    </div>
  );

  return (
    <div className="space-y-1">
      {conversationError && (
        <p className="text-xs py-1 text-amber-700 dark:text-amber-300" role="alert">
          Conversations could not be loaded.
        </p>
      )}
      {conversation.length > 0 && (
        <div className="space-y-1 pb-2 mb-2 border-b border-border">
          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide px-2.5 pt-1">Conversations</p>
          {conversation.map(message => {
            const style = CHANNEL_STYLE[message.channel] ?? CHANNEL_STYLE.email;
            const Icon = style.icon;
            return (
              <div key={`${message.source}-${message.id}`} className="flex items-start gap-3 p-2.5 rounded-lg hover:bg-muted/30 transition-colors">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${style.color}`}>
                  <Icon className="w-3.5 h-3.5" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium truncate">{message.subject || message.body || 'Message'}</p>
                    <span className="text-[11px] px-1.5 py-0.5 bg-muted rounded capitalize text-muted-foreground">{message.direction}</span>
                    {message.intent && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">{message.intent}</span>
                    )}
                  </div>
                  {message.subject && message.body && <p className="text-xs text-muted-foreground truncate mt-0.5">{message.body}</p>}
                  {message.aiSummary && <p className="text-xs text-muted-foreground mt-0.5">{message.aiSummary}</p>}
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {new Date(message.occurredAt).toLocaleString()} · {message.channel}
                    {message.status ? ` · ${message.status}` : ''}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {entries.map(entry => {
        const cfg = typeConfig[entry.type];
        const Icon = cfg.icon;
        return (
          <div key={`${entry.type}-${entry.id}`} className="flex items-start gap-3 p-2.5 rounded-lg hover:bg-muted/30 transition-colors">
            <div className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${cfg.color}`}>
              <Icon className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium truncate">{entry.title}</p>
                <span className="text-[11px] px-1.5 py-0.5 bg-muted rounded capitalize text-muted-foreground">{entry.type}</span>
              </div>
              {entry.description && <p className="text-xs text-muted-foreground truncate mt-0.5">{entry.description}</p>}
              <p className="text-[11px] text-muted-foreground mt-0.5">{new Date(entry.created_at).toLocaleString()}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
