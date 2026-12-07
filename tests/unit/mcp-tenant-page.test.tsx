// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const queryState = vi.hoisted(() => ({
  byUrl: {} as Record<string, { data?: unknown; error: Error | null; isLoading: boolean; refetch: ReturnType<typeof vi.fn> }>,
}));

vi.mock('@/lib/query/client', () => ({
  useApiQuery: (_key: unknown, url: string) =>
    queryState.byUrl[url] ?? { data: undefined, error: null, isLoading: false, refetch: vi.fn() },
}));

vi.mock('@/lib/modules/client-gate', () => ({
  useModules: () => ({ modules: [], hasModule: () => true, hasFeature: () => true, loaded: true, refresh: vi.fn(async () => undefined) }),
}));

vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));

import TenantMcpPage from '@/app/tenant/mcp/page';

function wrapped(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('Tenant MCP page (/tenant/mcp)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryState.byUrl = {};
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows Enable MCP Server banner when module is inactive', () => {
    queryState.byUrl['/api/v1/mcp'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        ok: true,
        data: {
          endpoint: '/api/v1/mcp',
          transport: 'streamable-http',
          module: 'mcp-server',
          moduleEnabled: false,
          tools: [
            { name: 'crm_workspace_info', title: 'Workspace Info', description: 'Info', readOnly: true, permission: null, apiScope: null, sampleArgs: {} },
          ],
        },
      },
    };
    wrapped(<TenantMcpPage />);
    expect(screen.getByText('Module Inactive')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Enable MCP Server/i })).toBeTruthy();
  });

  it('runs a live tool call via /api/v1/mcp in the playground when active', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'text', text: '{"workspace":{"name":"Acme"}}' }] },
        }),
      })),
    );

    queryState.byUrl['/api/v1/mcp'] = {
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        ok: true,
        data: {
          endpoint: '/api/v1/mcp',
          transport: 'streamable-http',
          module: 'mcp-server',
          moduleEnabled: true,
          tools: [
            { name: 'crm_workspace_info', title: 'Workspace Info', description: 'Info', readOnly: true, permission: null, apiScope: null, sampleArgs: {} },
          ],
        },
      },
    };

    wrapped(<TenantMcpPage />);
    expect(screen.getByText('Module Active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Run Tool via \/api\/v1\/mcp/i }));
    await waitFor(() => expect(screen.getByText(/\{"workspace":\{"name":"Acme"\}\}/)).toBeTruthy());
  });

  it('shows InlineErrorState on failed load', () => {
    queryState.byUrl['/api/v1/mcp'] = {
      isLoading: false,
      error: new Error('Server offline'),
      refetch: vi.fn(),
    };
    wrapped(<TenantMcpPage />);
    expect(screen.getByRole('alert').textContent).toContain('Failed to load MCP Server status: Server offline');
  });
});
