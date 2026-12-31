/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import Link from 'next/link';
import { Loader2, Mail } from 'lucide-react';
import { useApiQuery } from '@/lib/query/client';
import { formatRelativeTime } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';

export interface ContactEmailThreadRow {
  id: string;
  subject: string | null;
  lastMessageAt: string | null;
  messageCount: number;
  unreadCount: number;
}

interface ContactEmailThreadsResponse {
  data?: ContactEmailThreadRow[];
  mailboxConnected?: boolean;
}

/**
 * The contact page's "Emails" tab (flow review finding 4): the synced email
 * threads linked to this contact, each opening in the inbox, where the rep
 * reads and replies. Only a real read error shows the error state; an empty
 * list says whether a mailbox is connected at all.
 */
export default function ContactEmailThreads({ contactId }: { contactId: string }) {
  const { data, isLoading, error, refetch } = useApiQuery<ContactEmailThreadsResponse>(
    ['tenant', 'contacts', contactId, 'email-threads'],
    `/api/tenant/contacts/${contactId}/email-threads`,
  );
  const threads = data?.data ?? [];

  return (
    <div className="admin-card overflow-hidden">
      <div className="px-5 py-3 border-b border-border flex items-center justify-between">
        <p className="text-sm font-semibold">Emails</p>
        <Link href="/tenant/inbox" className="text-xs text-muted-foreground hover:text-foreground">Open inbox</Link>
      </div>
      {isLoading ? (
        <div className="flex justify-center py-10"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
      ) : error ? (
        <div className="p-4">
          <InlineErrorState message={`Could not load this contact's emails: ${error.message}`} onRetry={() => void refetch()} />
        </div>
      ) : threads.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted-foreground">
          {data?.mailboxConnected
            ? 'No synced emails with this contact yet.'
            : 'No mailbox is connected, so emails are not synced yet. Connect one under Settings → Integrations.'}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Link
                href={`/tenant/inbox?thread=${encodeURIComponent(thread.id)}`}
                className="flex items-center gap-4 px-5 py-3 hover:bg-accent/20 transition-colors"
              >
                <Mail className="w-4 h-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className={`text-sm truncate ${thread.unreadCount > 0 ? 'font-semibold' : ''}`}>
                    {thread.subject || '(no subject)'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {thread.messageCount} {thread.messageCount === 1 ? 'message' : 'messages'}
                    {thread.unreadCount > 0 && ` · ${thread.unreadCount} unread`}
                  </p>
                </div>
                {thread.lastMessageAt && (
                  <p className="text-xs text-muted-foreground shrink-0">{formatRelativeTime(thread.lastMessageAt)}</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
