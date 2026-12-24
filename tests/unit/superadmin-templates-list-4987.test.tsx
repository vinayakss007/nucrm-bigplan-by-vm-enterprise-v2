// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4987 — the templates list must count assignments from the field the API
 * sends (`tenantCount`) and its Clone/Assign buttons must do something.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const H = vi.hoisted(() => ({
  fetch: vi.fn(),
  template: {
    id: 'tpl-1',
    name: 'Startup',
    description: 'A starter workspace',
    icon: null as string | null,
    status: 'active',
    isBuiltin: false,
    tenantCount: 3,
    modules: ['crm'],
    createdAt: '2026-01-01T00:00:00Z',
  },
}));

vi.mock('@/lib/query/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/query/client')>();
  return {
    ...actual,
    useApiQuery: () => ({ data: { data: [H.template] }, isLoading: false, error: null, refetch: vi.fn() }),
  };
});
vi.mock('@/lib/fetch-json', () => ({ fetchJsonOrThrow: H.fetch }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode } & Record<string, unknown>) =>
    <a href={href} {...rest}>{children}</a>,
}));

import SuperAdminTemplatesPage from '@/app/superadmin/templates/page';

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><SuperAdminTemplatesPage /></QueryClientProvider>);
}

beforeEach(() => {
  H.fetch.mockReset();
});

describe('superadmin templates list (#4987)', () => {
  it('counts assignments from tenantCount, the field the API sends', () => {
    mount();
    // The stats row and the card both read the joined count, never 0.
    expect(screen.getByText('Total Assignments').parentElement?.textContent).toContain('3');
    expect(screen.getAllByText('3').length).toBeGreaterThan(0);
  });

  it('clones through the detail read and the create route', async () => {
    H.fetch.mockImplementation(async (url: string) => (
      url.includes('/api/superadmin/templates/tpl-1')
        ? { data: { name: 'Startup', description: 'A starter workspace', icon: null, modules: ['crm'], custom_fields: [], pipelines: [], automations: [] } }
        : {}
    ));
    mount();

    fireEvent.click(screen.getByRole('button', { name: /clone/i }));

    await waitFor(() => expect(H.fetch).toHaveBeenCalledTimes(2));
    expect(H.fetch.mock.calls[0]![0]).toBe('/api/superadmin/templates/tpl-1');
    expect(H.fetch.mock.calls[1]![0]).toBe('/api/superadmin/templates');
    expect(JSON.parse((H.fetch.mock.calls[1]![1] as { body: string }).body)).toMatchObject({
      name: 'Startup (copy)', status: 'draft', modules: ['crm'],
    });
  });

  it('opens the shared assign dialog from a row', () => {
    mount();
    expect(screen.queryByLabelText('Tenant ID to assign this template to')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /assign/i }));
    expect(screen.getByLabelText('Tenant ID to assign this template to')).toBeTruthy();
  });
});
