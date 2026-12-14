/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * WhatsApp workspace inbox (#4620).
 *
 * The backend (send, messages, templates, inbound webhook) shipped long before
 * this page. It reads the existing tenant APIs: the conversation list from
 * /whatsapp/conversations, one thread from /whatsapp/messages, and sends
 * through /whatsapp/send.
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import toast from 'react-hot-toast';
import { MessageCircle, Send, Settings } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ConversationSummary {
  id: string;
  contactId: string | null;
  contactName: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  lastMessage: { content: string; direction: string; status: string; createdAt: string | null } | null;
  unread: number;
  replyTo: string;
}

interface WaMessage {
  id: string;
  conversationId: string;
  direction: string;
  content: string;
  status: string;
  createdAt: string;
}

const CONVERSATIONS_KEY = ['tenant', 'whatsapp', 'conversations'] as const;

const conversationTitle = (c: ConversationSummary) => c.contactName || c.replyTo || 'Unknown number';

export default function WhatsAppPage() {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'text' | 'template'>('text');
  const [text, setText] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [language, setLanguage] = useState('en');
  const threadEnd = useRef<HTMLDivElement | null>(null);

  const conversationsQuery = useApiQuery<{ data?: ConversationSummary[] }>(
    CONVERSATIONS_KEY,
    '/api/tenant/whatsapp/conversations',
  );
  const conversations = conversationsQuery.data?.data ?? [];
  const active = conversations.find((c) => c.id === selectedId) ?? conversations[0] ?? null;

  const messagesQuery = useApiQuery<{ data?: WaMessage[] }>(
    ['tenant', 'whatsapp', 'messages', active?.id ?? 'none'],
    `/api/tenant/whatsapp/messages?conversation_id=${active?.id ?? ''}`,
    { enabled: Boolean(active?.id) },
  );
  const messages = messagesQuery.data?.data ?? [];

  useEffect(() => {
    threadEnd.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, active?.id]);

  const conversationsFailed = Boolean(conversationsQuery.error) && !conversationsQuery.data;
  const messagesFailed = Boolean(messagesQuery.error) && !messagesQuery.data;

  const send = useMutation({
    mutationFn: async () => {
      if (!active) throw new Error('Choose a conversation first');
      if (!active.replyTo) throw new Error('This conversation has no number to reply to');
      if (mode === 'text' && !text.trim()) throw new Error('Write a message first');
      if (mode === 'template' && !templateName.trim()) throw new Error('Template name required');

      await fetchJsonOrThrow('/api/tenant/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: active.replyTo,
          contact_id: active.contactId ?? undefined,
          message_type: mode,
          ...(mode === 'template'
            ? { template_name: templateName.trim(), language, content: {} }
            : { content: { body: text.trim() } }),
        }),
      });
    },
    onSuccess: () => {
      toast.success('Message sent');
      setText('');
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'whatsapp'] });
    },
    onError: (e: Error) => toast.error(e.message || 'Send failed'),
  });

  if (conversationsQuery.isLoading) return <div className="p-6"><ListSkeleton /></div>;

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><MessageCircle className="w-6 h-6" /> WhatsApp</h1>
          <p className="text-sm text-muted-foreground">Read and answer the WhatsApp conversations filed against your contacts.</p>
        </div>
        <Link href="/tenant/settings/integrations" className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
          <Settings className="w-3.5 h-3.5" /> WhatsApp settings
        </Link>
      </div>

      {conversationsFailed ? (
        <InlineErrorState
          message={`Failed to load the conversations: ${conversationsQuery.error?.message || 'no response from the server'}`}
          onRetry={conversationsQuery.refetch}
        />
      ) : conversations.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <MessageCircle className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>No WhatsApp conversations yet.</p>
          <p className="text-xs mt-1">Inbound messages appear here once the WhatsApp integration is connected; you can also start one from a contact.</p>
        </div>
      ) : (
        <div className="grid md:grid-cols-[280px_1fr] gap-3 min-h-[60vh]">
          {/* Conversation list */}
          <div className="border rounded-lg overflow-hidden bg-card">
            <div className="px-3 py-2 border-b text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Conversations ({conversations.length})
            </div>
            <div className="max-h-[65vh] overflow-y-auto">
              {conversations.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  aria-current={active?.id === c.id ? 'true' : undefined}
                  className={cn(
                    'w-full text-left px-3 py-2.5 border-b border-border/60 transition-colors',
                    active?.id === c.id ? 'bg-muted/60' : 'hover:bg-muted/30',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium truncate">{conversationTitle(c)}</span>
                    {c.unread > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-600 text-white shrink-0">{c.unread}</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate mt-0.5">
                    {c.lastMessage?.content || 'No messages'}
                  </p>
                  {c.lastMessageAt && (
                    <p className="text-[10px] text-muted-foreground/60 mt-0.5">{new Date(c.lastMessageAt).toLocaleString()}</p>
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* Thread + composer */}
          <div className="border rounded-lg bg-card flex flex-col min-h-[60vh]">
            <div className="px-3 py-2 border-b flex items-center justify-between gap-2">
              <span className="text-sm font-semibold truncate">{active ? conversationTitle(active) : 'Choose a conversation'}</span>
              {active && <span className="text-xs text-muted-foreground">{active.replyTo}</span>}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 max-h-[50vh]">
              {messagesFailed ? (
                <InlineErrorState
                  message={`Failed to load this conversation: ${messagesQuery.error?.message || 'no response from the server'}`}
                  onRetry={messagesQuery.refetch}
                />
              ) : messages.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No messages in this conversation yet.</p>
              ) : messages.map((m) => (
                <div
                  key={m.id}
                  className={cn(
                    'max-w-[80%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap break-words',
                    m.direction === 'inbound'
                      ? 'bg-muted/60 mr-auto'
                      : 'bg-violet-600 text-white ml-auto',
                  )}
                >
                  {m.content}
                  <div className={cn('text-[10px] mt-1', m.direction === 'inbound' ? 'text-muted-foreground/60' : 'text-white/70')}>
                    {new Date(m.createdAt).toLocaleString()} · {m.status}
                  </div>
                </div>
              ))}
              <div ref={threadEnd} />
            </div>

            <div className="border-t p-3 space-y-2">
              <div className="flex items-center gap-2">
                <select
                  aria-label="Message type"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'text' | 'template')}
                  className="px-2 py-1.5 text-xs rounded-lg border border-border bg-background"
                >
                  <option value="text">Text</option>
                  <option value="template">Template</option>
                </select>
                {mode === 'template' && (
                  <>
                    <input
                      value={templateName}
                      onChange={(e) => setTemplateName(e.target.value)}
                      placeholder="Template name"
                      aria-label="Template name"
                      className="flex-1 px-2 py-1.5 text-xs rounded-lg border border-border bg-background"
                    />
                    <input
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      placeholder="en"
                      aria-label="Template language"
                      className="w-16 px-2 py-1.5 text-xs rounded-lg border border-border bg-background"
                    />
                  </>
                )}
              </div>
              {mode === 'text' ? (
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  maxLength={1600}
                  rows={2}
                  placeholder={active ? 'Write a message…' : 'Choose a conversation first'}
                  aria-label="Message"
                  disabled={!active}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background resize-none"
                />
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Template messages send with no variables (components empty). Use the Meta template exactly as approved.
                </p>
              )}
              <div className="flex justify-end">
                <Button onClick={() => send.mutate()} disabled={!active || send.isPending}>
                  <Send className="w-4 h-4 mr-1.5" />{send.isPending ? 'Sending…' : 'Send'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
