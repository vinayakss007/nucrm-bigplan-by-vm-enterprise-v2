// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4992 — the token-control API-keys tab is no longer read-only: Add, Rotate
 * and Toggle reach the registry endpoints, and the list keeps its honest
 * failure state. (#5009 pinned the interim read-only state; this supersedes it.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TokenKeysTab from '@/components/superadmin/token-keys-tab';

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const KEY = {
  id: '44444444-4444-4444-8444-444444444444',
  service: 'openai', key_prefix: 'sk-l…cdef', is_primary: true, is_active: true,
  current_month_cents: 1200, last_used_at: '2026-03-04T10:00:00.000Z',
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TokenKeysTab apiKeys={[KEY]} formatCurrency={(cents) => `$${(cents / 100).toFixed(2)}`} />
    </QueryClientProvider>,
  );
}

const calls = () => vi.mocked(fetch).mock.calls;
const body = (i: number) => JSON.parse((calls()[i]![1] as { body: string }).body);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
});

describe('token-control API keys (#4992)', () => {
  it('does not claim the keys are managed elsewhere any more', () => {
    mount();
    expect(screen.queryByText(/Managed outside the console/)).toBeNull();
    expect(screen.getByText('Active API Keys')).toBeTruthy();
  });

  it('toggles a key through PATCH', async () => {
    mount();
    fireEvent.click(screen.getByLabelText('Disable key for openai'));
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect(calls()[0]![0]).toBe('/api/superadmin/token-control/keys');
    expect((calls()[0]![1] as { method: string }).method).toBe('PATCH');
    expect(body(0)).toEqual({ id: KEY.id, is_active: false });
  });

  it('rotates a secret through PATCH without echoing it', async () => {
    mount();
    fireEvent.click(screen.getByLabelText('Rotate key for openai'));
    fireEvent.change(screen.getByLabelText('New secret'), { target: { value: 'sk-new-9999999999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect(body(0)).toEqual({ id: KEY.id, secret: 'sk-new-9999999999' });
  });

  it('adds a key through POST with a budget in cents', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /add key/i }));
    fireEvent.change(screen.getByLabelText('Service'), { target: { value: 'anthropic' } });
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Prod' } });
    fireEvent.change(screen.getByLabelText('Secret'), { target: { value: 'sk-ant-123456' } });
    fireEvent.change(screen.getByLabelText('Monthly budget'), { target: { value: '12.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect((calls()[0]![1] as { method: string }).method).toBe('POST');
    expect(body(0)).toEqual({ service: 'anthropic', key_name: 'Prod', secret: 'sk-ant-123456', monthly_budget_cents: 1250 });
  });
});
