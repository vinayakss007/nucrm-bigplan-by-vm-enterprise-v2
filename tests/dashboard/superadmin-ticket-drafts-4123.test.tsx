// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = vi.hoisted(() => ({
  data: {
    tickets: [
      { id: 'T1', subject: 'First ticket', message: 'hello', status: 'open', priority: 'high', tenant_name: 'Acme' },
      { id: 'T2', subject: 'Second ticket', message: 'world', status: 'open', priority: 'normal', tenant_name: 'Globex' },
    ],
    counts: { open: 2 },
  },
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: () => ({ data: state.data, error: null, isLoading: false, refetch: vi.fn() }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import TicketsPage from '@/app/superadmin/tickets/page';

const mount = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><TicketsPage /></QueryClientProvider>);
};

beforeEach(() => vi.clearAllMocks());

describe('#4123: superadmin reply drafts are scoped to their ticket', () => {
  it('a draft typed on one ticket is not shown on another', () => {
    mount();
    fireEvent.click(screen.getByText('First ticket'));
    const first = screen.getByPlaceholderText('Reply to this ticket...') as HTMLTextAreaElement;
    fireEvent.change(first, { target: { value: 'reply for A' } });
    expect(first.value).toBe('reply for A');

    fireEvent.click(screen.getByText('Second ticket'));
    const second = screen.getByPlaceholderText('Reply to this ticket...') as HTMLTextAreaElement;
    expect(second.value).toBe('');

    fireEvent.click(screen.getByText('First ticket'));
    expect((screen.getByPlaceholderText('Reply to this ticket...') as HTMLTextAreaElement).value).toBe('reply for A');
  });

  it('the reply button stays disabled without a draft on the open ticket', () => {
    mount();
    fireEvent.click(screen.getByText('Second ticket'));
    const button = screen.getByRole('button', { name: 'Reply' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Reply to this ticket...'), { target: { value: 'hello' } });
    expect((screen.getByRole('button', { name: 'Reply' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
