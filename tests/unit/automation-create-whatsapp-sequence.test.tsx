// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, unknown> }));
const postMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({})));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    registry.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));
vi.mock('@/lib/fetch-json', () => ({
  fetchJsonOrThrow: postMock,
  fetchJsonSafe: vi.fn(async () => ({ status: 'ok', data: {} })),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: vi.fn(async (_msg: string, fn: () => unknown) => fn()),
}));

import AutomationPage from '@/app/tenant/automation/page';

const ok = (data: unknown) => ({ data, error: null, isLoading: false, refetch: vi.fn() });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const node: ReactNode = <AutomationPage />;
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function openCreateForm() {
  fireEvent.click(screen.getByRole('button', { name: /New Automation/ }));
  fireEvent.change(screen.getByPlaceholderText('e.g. Follow up after deal won'), { target: { value: 'Lead follow-up' } });
  fireEvent.change(screen.getByDisplayValue('Contact Created'), { target: { value: 'lead.created' } });
}

function submitPayload() {
  const call = postMock.mock.calls.find((c) => c[0] === '/api/tenant/automations');
  expect(call).toBeTruthy();
  const init = call![1] as { body: string };
  return JSON.parse(init.body) as {
    trigger_type: string;
    actions: Array<{ type: string; config: Record<string, string> }>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  registry.byUrl = {
    '/api/tenant/automation/workflows': ok({ data: [] }),
    '/api/tenant/automations': ok({ data: [] }),
    '/api/tenant/sequences': ok({ data: [{ id: 'seq-1', name: 'Lead Welcome Drip', status: 'active' }] }),
  };
});
afterEach(() => cleanup());

describe('create automation form: WhatsApp and sequence enrollment', () => {
  it('sends the chosen WhatsApp template and language in the action config', async () => {
    mount();
    openCreateForm();
    fireEvent.change(screen.getByDisplayValue('Send Notification'), { target: { value: 'send_whatsapp' } });
    fireEvent.change(screen.getByPlaceholderText(/welcome_message/), { target: { value: 'lead_welcome' } });
    fireEvent.change(screen.getByPlaceholderText('en'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledWith('/api/tenant/automations', expect.anything()));
    const payload = submitPayload();
    expect(payload.trigger_type).toBe('lead.created');
    expect(payload.actions[0]).toMatchObject({
      type: 'send_whatsapp',
      config: expect.objectContaining({ template_name: 'lead_welcome', language: 'hi' }),
    });
  });

  it('requires selecting a sequence before enrolling', async () => {
    mount();
    openCreateForm();
    fireEvent.change(screen.getByDisplayValue('Send Notification'), { target: { value: 'enroll_sequence' } });
    const create = screen.getByRole('button', { name: 'Create' });
    expect((create as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByDisplayValue('Select a sequence…'), { target: { value: 'seq-1' } });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(create);

    await waitFor(() => expect(postMock).toHaveBeenCalledWith('/api/tenant/automations', expect.anything()));
    expect(submitPayload().actions[0]).toMatchObject({
      type: 'enroll_sequence',
      config: expect.objectContaining({ sequence_id: 'seq-1' }),
    });
  });
});
