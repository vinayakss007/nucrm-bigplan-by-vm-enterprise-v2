// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * finder4 #5 — the inbox page after the read scope.
 *
 * Pins: an empty scoped list explains what the member can see instead of
 * showing an error; a member whose role cannot send email gets no reply box
 * and a reason; a rep with the email permission keeps the reply box.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const results = vi.hoisted(() => ({
  list: { data: { data: [] as unknown[], scope: 'own' }, error: null, isLoading: false, refetch: () => undefined },
  thread: { data: { data: { thread: {}, messages: [] as unknown[], canReply: true } }, error: null, isLoading: false },
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) => (String(url) === '/api/tenant/inbox' ? results.list : results.thread),
}));
vi.mock('@/lib/fetch-json', () => ({
  fetchJsonSafe: async () => ({ status: 'error' }),
  fetchJsonOrThrow: async () => ({}),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import InboxPage from '@/app/tenant/inbox/page';

const wrap = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><InboxPage /></QueryClientProvider>,
);
const THREAD = {
  id: 't1', subject: 'Renewal', contactId: 'c1', contactFirstName: 'Ada', contactLastName: null, contactEmail: 'ada@example.test',
  lastMessageAt: null, messageCount: 1, unreadCount: 0,
};
const MESSAGE = {
  id: 'm1', direction: 'inbound', fromEmail: 'ada@example.test', toEmails: [], subject: 'Renewal', bodyText: 'Hello', sentAt: null, isRead: false,
};

beforeEach(() => {
  results.list.data = { data: [], scope: 'own' };
  results.thread.data = { data: { thread: THREAD, messages: [MESSAGE], canReply: true } };
});

describe('inbox page (finder4 #5)', () => {
  it('a member with nothing in scope gets an explanation, not an error', () => {
    wrap();
    expect(screen.getByText(/mail with contacts you can view/)).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it('an admin with an empty inbox is pointed at connecting a mailbox', () => {
    results.list.data = { data: [], scope: 'workspace' };
    wrap();
    expect(screen.getByText(/Connect a mailbox/)).toBeTruthy();
  });

  it("a rep sees their contact's thread and keeps the reply box", () => {
    results.list.data = { data: [THREAD], scope: 'own' };
    wrap();
    expect(screen.getByText('Hello')).toBeTruthy();
    expect(screen.getByLabelText('Reply')).toBeTruthy();
    expect(screen.getByLabelText('Send reply')).toBeTruthy();
  });

  it('a reader whose role cannot send email gets no reply box and a reason', () => {
    results.list.data = { data: [THREAD], scope: 'own' };
    results.thread.data = { data: { thread: THREAD, messages: [MESSAGE], canReply: false } };
    wrap();
    expect(screen.getByText('Hello')).toBeTruthy();
    expect(screen.queryByLabelText('Reply')).toBeNull();
    expect(screen.getByText(/your role cannot send email/)).toBeTruthy();
  });
});
