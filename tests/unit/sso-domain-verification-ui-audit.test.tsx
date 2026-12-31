// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5447 follow-up: the SSO settings page shows each provider's email domains with
 * their TXT record and a "Check DNS" button, plus a banner while any domain is
 * unverified (email-based SSO start answers 404 for it until then).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toastMock }));

type QueryResult = { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> };
const registry = vi.hoisted(() => ({ byUrl: {} as Record<string, QueryResult> }));
vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    registry.byUrl[url] ?? (url === '/api/tenant/me'
      ? { data: { is_admin: true }, error: null, isLoading: false, refetch: vi.fn() }
      : { data: undefined, error: null, isLoading: false, refetch: vi.fn() }),
}));

import { readFileSync } from 'node:fs';
import SsoDomainVerificationPanel, {
  DNS_NOT_FOUND_MESSAGE,
  DOMAIN_TAKEN_MESSAGE,
} from '@/components/tenant/settings/sso-domain-verification';

const PROVIDER_ID = '70000000-0000-0000-0000-0000000000a1';
const TXT_HOST = '_nucrm-sso-challenge.acme.test';
const TXT_VALUE = 'nucrm-sso-verification=tok123';

const ok = (data: unknown): QueryResult => ({ data, error: null, isLoading: false, refetch: vi.fn() });

function providersRead(verified: boolean) {
  return ok({
    data: [{
      id: PROVIDER_ID,
      name: 'Acme Okta',
      is_active: true,
      config: { issuer: 'https://idp.acme.test', client_id: 'cid', email_domains: ['acme.test'] },
      domain_verification: [{
        domain: 'acme.test',
        verified,
        verified_at: verified ? '2026-01-01T00:00:00.000Z' : null,
        txt_host: TXT_HOST,
        txt_value: TXT_VALUE,
      }],
    }],
  });
}

let client: QueryClient;
let calls: { url: string; method: string; body: unknown }[];
function stubFetch(status: number, body: unknown) {
  globalThis.fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: JSON.parse(init?.body ?? '{}') });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
}

// The settings page itself is mounted only by the #2872 suite (its overlap pin), so this
// suite mounts the panel the page renders and pins the wiring from the source.
const renderPage = () => render(
  <QueryClientProvider client={client}>
    <SsoDomainVerificationPanel enabled />
  </QueryClientProvider> as ReactNode,
);

beforeEach(() => {
  calls = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.spyOn(client, 'invalidateQueries');
  registry.byUrl = { '/api/tenant/sso/providers': providersRead(false) };
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SSO settings: domain verification UI', () => {
  it('the SSO settings page renders the panel', () => {
    const src = readFileSync('app/tenant/settings/sso/page.tsx', 'utf8');
    expect(src).toMatch(/import SsoDomainVerificationPanel from '@\/components\/tenant\/settings\/sso-domain-verification';/);
    expect(src).toMatch(/<SsoDomainVerificationPanel enabled=\{!failed\} \/>/);
  });

  it('shows the TXT record and the warning banner for an unverified domain', () => {
    stubFetch(200, {});
    renderPage();
    expect(screen.getByText('Not verified')).toBeTruthy();
    expect(screen.getByText(TXT_HOST)).toBeTruthy();
    expect(screen.getByText(TXT_VALUE)).toBeTruthy();
    expect(screen.getByRole('button', { name: `Copy TXT record name for acme.test` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `Copy TXT record value for acme.test` })).toBeTruthy();
    const banner = screen.getAllByRole('alert').find((el) => /Email-based SSO sign-in is off/.test(el.textContent ?? ''));
    expect(banner?.textContent).toContain('acme.test');
  });

  it('a verified domain shows Verified, no record, no banner and no Check DNS', () => {
    registry.byUrl['/api/tenant/sso/providers'] = providersRead(true);
    stubFetch(200, {});
    renderPage();
    expect(screen.getByText('Verified')).toBeTruthy();
    expect(screen.queryByText(TXT_HOST)).toBeNull();
    expect(screen.queryByText(/Email-based SSO sign-in is off/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Check DNS/ })).toBeNull();
  });

  it('Check DNS posts the domain to verify-domain and refreshes on success', async () => {
    stubFetch(200, { data: { domain: 'acme.test', verified: true, verified_at: '2026-01-01T00:00:00.000Z' } });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Check DNS for acme.test' }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('acme.test verified'));
    expect(calls).toEqual([{
      url: `/api/tenant/sso/providers/${PROVIDER_ID}/verify-domain`,
      method: 'POST',
      body: { domain: 'acme.test' },
    }]);
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['tenant', 'sso', 'providers'] });
  });

  it('a 400 says the TXT record is not found yet', async () => {
    stubFetch(400, { error: `TXT record not found. Add ${TXT_HOST} with the value ${TXT_VALUE} and try again.` });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Check DNS for acme.test' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(DNS_NOT_FOUND_MESSAGE));
    expect(DNS_NOT_FOUND_MESSAGE).toMatch(/TXT record not found yet.*DNS.*can take a while/);
    expect(toastMock.error).toHaveBeenCalledWith(DNS_NOT_FOUND_MESSAGE);
    expect(client.invalidateQueries).not.toHaveBeenCalled();
  });

  it('a 409 says another workspace already verified the domain', async () => {
    stubFetch(409, { error: 'Another workspace has already verified this domain for SSO' });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Check DNS for acme.test' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(DOMAIN_TAKEN_MESSAGE));
  });
});
