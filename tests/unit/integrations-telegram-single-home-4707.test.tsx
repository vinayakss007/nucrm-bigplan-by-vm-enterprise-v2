// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * #4707 — Telegram has one home.
 *
 * The Connections tile collected a bot token and chat id into the tenant
 * `integrations` table, but nothing reads that row: the sender
 * (`sendTelegramToUser`) and the bot webhook both resolve `users.telegram*`.
 * Configuring it there silently did nothing. The tile now routes to
 * Settings → Telegram, the one surface that takes effect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    url === '/api/tenant/me'
      ? { data: { is_admin: true }, error: null, isLoading: false, refetch: vi.fn() }
      : { data: { data: [] }, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_message: string, fn: () => unknown) => fn(),
  ConfirmDialog: () => null,
}));

import IntegrationsPage from '@/app/tenant/settings/integrations/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  push.mockClear();
});
afterEach(cleanup);

describe('Connections → Telegram', () => {
  it('routes to the per-user Telegram settings instead of opening a dead form', () => {
    wrapped(<IntegrationsPage />);

    fireEvent.click(screen.getByText('Telegram').closest('button') as HTMLButtonElement);

    expect(push).toHaveBeenCalledWith('/tenant/settings/telegram');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the modal for connectors that really are tenant-level', () => {
    wrapped(<IntegrationsPage />);

    fireEvent.click(screen.getByText('Slack').closest('button') as HTMLButtonElement);

    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /connect slack/i })).toBeTruthy();
  });
});
