// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Flow review finding 4: the contact page's Emails tab lists the contact's
 * synced threads and opens each in the inbox; the inbox deep-links a thread
 * with `?thread=` and links the thread's contact back to the contact page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  panel: { data: undefined as unknown, error: null as null | { message: string }, isLoading: false, refetch: () => undefined },
  list: { data: { data: [] as unknown[], scope: 'own' }, error: null, isLoading: false, refetch: () => undefined },
  thread: { data: undefined as unknown, error: null, isLoading: false },
  threadUrls: [] as string[],
  search: new URLSearchParams(),
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => {
    if (url.endsWith('/email-threads')) return h.panel;
    if (url === '/api/tenant/inbox') return h.list;
    h.threadUrls.push(url);
    return h.thread;
  },
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => h.search }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/lib/fetch-json', () => ({
  fetchJsonSafe: async () => ({ status: 'error' }),
  fetchJsonOrThrow: async () => ({}),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import ContactEmailThreads from '@/components/tenant/contact-email-threads';
import InboxPage from '@/app/tenant/inbox/page';

const T1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const T2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
const CONTACT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LISTED = {
  id: T1, subject: 'Renewal', contactId: CONTACT, contactFirstName: 'Ada', contactLastName: 'Lovelace', contactEmail: 'ada@example.test',
  lastMessageAt: null, messageCount: 1, unreadCount: 0,
};

beforeEach(() => {
  h.panel = { data: undefined, error: null, isLoading: false, refetch: () => undefined };
  h.list = { data: { data: [], scope: 'own' }, error: null, isLoading: false, refetch: () => undefined };
  h.thread = { data: { data: { thread: { id: T1, contactId: CONTACT, subject: 'Renewal' }, messages: [], canReply: true } }, error: null, isLoading: false };
  h.threadUrls = [];
  h.search = new URLSearchParams();
});

describe('contact Emails tab', () => {
  it('lists the threads, each opening in the inbox', () => {
    h.panel.data = {
      data: [
        { id: T1, subject: 'Renewal', lastMessageAt: null, messageCount: 3, unreadCount: 2 },
        { id: T2, subject: null, lastMessageAt: null, messageCount: 1, unreadCount: 0 },
      ],
      mailboxConnected: true,
    };
    render(<ContactEmailThreads contactId={CONTACT} />);
    expect(screen.getByText('Renewal').closest('a')?.getAttribute('href')).toBe(`/tenant/inbox?thread=${T1}`);
    expect(screen.getByText('(no subject)').closest('a')?.getAttribute('href')).toBe(`/tenant/inbox?thread=${T2}`);
    expect(screen.getByText(/3 messages · 2 unread/)).toBeTruthy();
  });

  it('an empty list with a connected mailbox says so, without an error', () => {
    h.panel.data = { data: [], mailboxConnected: true };
    render(<ContactEmailThreads contactId={CONTACT} />);
    expect(screen.getByText('No synced emails with this contact yet.')).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it('an empty list with no mailbox points at connecting one', () => {
    h.panel.data = { data: [], mailboxConnected: false };
    render(<ContactEmailThreads contactId={CONTACT} />);
    expect(screen.getByText(/No mailbox is connected/)).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it('a real read failure shows the error with a retry', () => {
    h.panel.error = { message: 'Server error' };
    render(<ContactEmailThreads contactId={CONTACT} />);
    expect(screen.getByText(/Could not load this contact's emails: Server error/)).toBeTruthy();
  });
});

describe('inbox deep link and contact link', () => {
  it('?thread= opens that thread even when it is not in the list', () => {
    h.list.data = { data: [LISTED], scope: 'own' };
    h.search = new URLSearchParams({ thread: T2 });
    render(<InboxPage />);
    expect(h.threadUrls).toContain(`/api/tenant/inbox/${T2}`);
    expect(h.threadUrls).not.toContain(`/api/tenant/inbox/${T1}`);
  });

  it('a non-id ?thread= is ignored and the newest thread opens', () => {
    h.list.data = { data: [LISTED], scope: 'own' };
    h.search = new URLSearchParams({ thread: '../contacts' });
    render(<InboxPage />);
    expect(h.threadUrls.every((u) => u === `/api/tenant/inbox/${T1}`)).toBe(true);
  });

  it("the thread's contact name links to the contact page", () => {
    h.list.data = { data: [LISTED], scope: 'own' };
    render(<InboxPage />);
    const link = screen.getByRole('link', { name: 'Ada Lovelace' });
    expect(link.getAttribute('href')).toBe(`/tenant/contacts/${CONTACT}`);
  });

  it('the reply box follows canReply', () => {
    h.list.data = { data: [LISTED], scope: 'own' };
    h.thread.data = { data: { thread: { id: T1, contactId: CONTACT }, messages: [], canReply: false } };
    render(<InboxPage />);
    expect(screen.queryByLabelText('Reply')).toBeNull();
  });
});
