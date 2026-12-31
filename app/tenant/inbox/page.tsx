/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow, fetchJsonSafe } from '@/lib/fetch-json';
import { formatDateTimeShort } from '@/lib/utils';
import { isEntityId } from '@/lib/id';
import InlineErrorState from '@/components/shared/inline-error-state';
import { Button } from '@/components/ui/button';
import toast from 'react-hot-toast';
import { Inbox, Loader2, Send } from 'lucide-react';

interface ThreadRow {
  id: string;
  subject: string | null;
  contactId: string | null;
  contactFirstName: string | null;
  contactLastName: string | null;
  contactEmail: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  unreadCount: number;
}

interface MessageRow {
  id: string;
  direction: string;
  fromEmail: string;
  toEmails: unknown;
  subject: string | null;
  bodyText: string | null;
  sentAt: string | null;
  isRead: boolean;
}

const THREADS_QUERY = ['tenant', 'inbox'] as const;

function displayName(thread: ThreadRow): string {
  const name = [thread.contactFirstName, thread.contactLastName].filter(Boolean).join(' ');
  return name || thread.contactEmail || 'Unknown sender';
}

export default function InboxPage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-8"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>}>
      <InboxView />
    </Suspense>
  );
}

function InboxView() {
  const { data, isLoading, error, refetch } = useApiQuery<{ data?: ThreadRow[]; scope?: 'workspace' | 'own' }>(
    THREADS_QUERY,
    '/api/tenant/inbox',
  );
  const threads = data?.data ?? [];
  // `?thread=<id>` (the contact page's Emails tab) opens that thread even when
  // it is not among the newest listed; its API answers 404 outside the scope.
  // null outside the app router (pages-router compat, tests). Only an id is
  // accepted, since it becomes part of the API path.
  const linkedParam = useSearchParams()?.get('thread') ?? null;
  const linkedThread = linkedParam && isEntityId(linkedParam) ? linkedParam : null;
  const [selectedId, setSelectedId] = useState<string | null>(linkedThread);
  const selectedThreadId = selectedId ?? threads[0]?.id ?? null;
  const selected = threads.find((t) => t.id === selectedThreadId) ?? null;

  return (
    <div className="flex h-[calc(100vh-140px)] gap-3">
      <aside className="w-72 shrink-0 overflow-y-auto admin-card p-2">
        <h1 className="flex items-center gap-2 px-2 py-1.5 text-sm font-bold">
          <Inbox className="w-4 h-4 text-violet-600" /> Inbox
        </h1>

        {isLoading && (
          <div className="flex justify-center py-8"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
        )}
        {error && (
          <InlineErrorState message={`Could not load the inbox: ${error.message}`} onRetry={refetch} />
        )}
        {!isLoading && !error && threads.length === 0 && (
          <p className="px-2 py-6 text-xs text-muted-foreground text-center">
            {data?.scope === 'own'
              ? 'No mail for you yet. You see mail from a mailbox you connected and mail with contacts you can view.'
              : 'No synced mail yet. Connect a mailbox under Settings → Integrations.'}
          </p>
        )}

        {threads.map((thread) => (
          <button
            key={thread.id}
            type="button"
            onClick={() => setSelectedId(thread.id)}
            className={`w-full rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent ${
              selectedThreadId === thread.id ? 'bg-accent' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-semibold">{displayName(thread)}</span>
              {thread.unreadCount > 0 && (
                <span className="shrink-0 rounded-full bg-violet-600 px-1.5 text-[10px] font-bold text-white">
                  {thread.unreadCount}
                </span>
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">{thread.subject || '(no subject)'}</p>
            {thread.lastMessageAt && (
              <p className="text-[10px] text-muted-foreground">{formatDateTimeShort(thread.lastMessageAt)}</p>
            )}
          </button>
        ))}
      </aside>

      <section className="flex-1 min-w-0 admin-card flex flex-col">
        {selectedThreadId
          ? <ThreadView key={selectedThreadId} threadId={selectedThreadId} listed={selected} />
          : (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              Select a conversation
            </div>
          )}
      </section>
    </div>
  );
}

function ThreadView({ threadId, listed }: { threadId: string; listed: ThreadRow | null }) {
  const queryClient = useQueryClient();
  const [reply, setReply] = useState('');
  const { data, isLoading, error } = useApiQuery<{ data?: { thread: ThreadRow; messages: MessageRow[]; canReply?: boolean } }>(
    ['tenant', 'inbox', threadId],
    `/api/tenant/inbox/${threadId}`,
  );
  const messages = data?.data?.messages ?? [];
  // The API returns the whole email_threads row; a deep-linked thread may not
  // be in the list, so its contact and subject come from here.
  const loaded: Partial<ThreadRow> | undefined = data?.data?.thread;
  const contactId = loaded?.contactId ?? listed?.contactId ?? null;
  // Older API responses carry no flag; the POST still enforces contacts.email.
  const canReply = data?.data?.canReply !== false;

  // Opening a thread clears its unread badge; a refused mark-read is logged by
  // the API and must not block reading.
  useEffect(() => {
    void fetchJsonSafe(`/api/tenant/inbox/${threadId}`, { method: 'PATCH' }).then((result) => {
      if (result.status === 'ok') void queryClient.invalidateQueries({ queryKey: THREADS_QUERY });
    });
  }, [threadId, queryClient]);

  const replyMutation = useMutation({
    mutationFn: async (body: string) => fetchJsonOrThrow(`/api/tenant/inbox/${threadId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    }),
    onSuccess: () => {
      toast.success('Reply sent');
      setReply('');
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'inbox'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (isLoading) {
    return <div className="flex flex-1 items-center justify-center"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>;
  }
  if (error) {
    return <div className="p-4"><InlineErrorState message={`Could not load the conversation: ${error.message}`} onRetry={() => queryClient.invalidateQueries({ queryKey: ['tenant', 'inbox', threadId] })} /></div>;
  }

  return (
    <>
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
        <p className="truncate text-sm font-semibold">{loaded?.subject || listed?.subject || '(no subject)'}</p>
        {contactId && (
          <Link href={`/tenant/contacts/${contactId}`} className="shrink-0 text-xs font-medium text-violet-600 hover:underline">
            {listed ? displayName(listed) : 'Open contact'}
          </Link>
        )}
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 && <p className="text-sm text-muted-foreground">No messages in this thread.</p>}
        {messages.map((message) => (
          <article
            key={message.id}
            className={`max-w-[85%] rounded-xl border px-3 py-2 ${
              message.direction === 'outbound'
                ? 'ml-auto border-violet-200 bg-violet-50/60 dark:border-violet-900/40 dark:bg-violet-950/20'
                : 'border-border bg-card'
            }`}
          >
            <header className="mb-1 flex items-center justify-between gap-3 text-[10px] text-muted-foreground">
              <span className="font-semibold">{message.fromEmail}</span>
              {message.sentAt && <span>{formatDateTimeShort(message.sentAt)}</span>}
            </header>
            <p className="whitespace-pre-wrap text-xs">{message.bodyText || '(empty message)'}</p>
          </article>
        ))}
      </div>

      {!canReply && (
        <p className="border-t border-border p-3 text-xs text-muted-foreground">
          You can read this conversation, but your role cannot send email. Ask a workspace admin for the email permission to reply.
        </p>
      )}
      {canReply && (
      <form
        className="flex items-end gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (reply.trim()) replyMutation.mutate(reply.trim());
        }}
      >
        <textarea
          aria-label="Reply"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          rows={2}
          placeholder="Reply…"
          className="flex-1 resize-none rounded-lg border border-border bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
        />
        <Button type="submit" aria-label="Send reply" disabled={replyMutation.isPending || !reply.trim()}>
          {replyMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </form>
      )}
    </>
  );
}
