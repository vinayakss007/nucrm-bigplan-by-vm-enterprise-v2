/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const { mockRequireAuth, mockRequireModule, mockTx, mockCreatorAuthority } = vi.hoisted(() => ({
  mockRequireAuth: vi.fn(),
  mockRequireModule: vi.fn(),
  // finder4 #2: an API key is held to its creator's role (lib/api/record-access.ts).
  mockCreatorAuthority: vi.fn(),
  mockTx: {
    select: vi.fn(),
    insert: vi.fn(),
  },
}));

vi.mock('@/lib/auth/middleware', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/middleware')>();
  return {
    ...actual,
    requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  };
});

vi.mock('@/lib/auth/invite-role-ceiling', () => ({
  readInviterAuthority: (...args: unknown[]) => mockCreatorAuthority(...args),
}));
vi.mock('@/drizzle/db', () => ({
  db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) },
}));
// Field rules are not under test here (see v1-session-rbac-owner-scope-audit).
vi.mock('@/lib/rbac/enforce', () => ({
  enforceFieldRead: async (_ctx: unknown, _entity: string, rows: unknown) => rows,
}));

vi.mock('@/lib/modules/gate', () => ({
  requireModule: (...args: unknown[]) => mockRequireModule(...args),
}));

vi.mock('@/lib/db/rls', () => ({
  withTenantContext: (_tid: string, _uid: string, fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
}));

vi.mock('@/lib/rate-limit', () => ({
  limiters: { api: { check: vi.fn(async () => ({ allowed: true, reset: 60 })) } },
}));

vi.mock('@/lib/errors-server', () => ({
  logError: vi.fn(async () => undefined),
}));

// #4720: the AI tools call the gateway; a fake keeps the test hermetic and
// lets each case choose success or a gateway refusal.
vi.mock('@/lib/ai/gateway', () => ({
  chat: vi.fn(),
  GatewayError: class GatewayError extends Error {
    code = 'all_providers_failed';
  },
}));

import { chat } from '@/lib/ai/gateway';

import { ModuleRegistry } from '@/lib/modules/registry';
import { GET, POST, DELETE } from '@/app/api/v1/mcp/route';

function makeAuthCtx(overrides: Record<string, unknown> = {}) {
  return {
    userId: '11111111-1111-1111-1111-111111111111',
    tenantId: '22222222-2222-2222-2222-222222222222',
    roleSlug: 'admin',
    // A real full-access key carries the 'scope:all' marker (#5353); the
    // role-level grant stays for the session-style permission checks here.
    permissions: { all: true, 'scope:all': true },
    isAdmin: true,
    isSuperAdmin: false,
    authMethod: 'api_key',
    user: { id: '11111111-1111-1111-1111-111111111111', email: 'agent@corp.test', full_name: 'Agent', is_super_admin: false },
    ...overrides,
  };
}

describe('Built-in MCP Server & mcp-server module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue(makeAuthCtx());
    mockRequireModule.mockResolvedValue(null);
    mockCreatorAuthority.mockResolvedValue({ roleSlug: 'admin', isAdmin: true, permissions: { all: true } });
  });

  it('registers mcp-server in ModuleRegistry with free+enterprise access', () => {
    const mod = ModuleRegistry.get('mcp-server');
    expect(mod).not.toBeNull();
    expect(mod?.category).toBe('integration');
    expect(mod?.pages).toContain('/tenant/mcp');
    expect((mod?.pricing?.free as { enabled?: boolean })?.enabled).toBe(true);
    expect((mod?.pricing?.enterprise as { enabled?: boolean })?.enabled).toBe(true);
  });

  it('GET /api/v1/mcp returns tool catalog and moduleEnabled status', async () => {
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      headers: { Accept: 'application/json' },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.moduleEnabled).toBe(true);
    expect(body.data.tools.map((t: { name: string }) => t.name)).toContain('crm_contacts_list');
  });

  it('GET /api/v1/mcp with text/event-stream returns 405 apiFail', async () => {
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      headers: { Accept: 'text/event-stream' },
    });
    const res = await GET(req);
    expect(res.status).toBe(405);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('METHOD_NOT_ALLOWED');
  });

  it('POST /api/v1/mcp returns 403 MODULE_DISABLED when mcp-server module is inactive', async () => {
    mockRequireModule.mockResolvedValue(NextResponse.json({ error: 'disabled' }, { status: 403 }));
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('MODULE_DISABLED');
  });

  it('POST /api/v1/mcp handles JSON-RPC tools/list via Streamable HTTP transport', async () => {
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual([
      'crm_workspace_info',
      'crm_contacts_list',
      'crm_leads_list',
      'crm_deals_list',
      'crm_tasks_list',
      'crm_task_create',
      // #4720 — AI tools registered from lib/mcp/ai-tools.ts.
      'crm_ai_summarize',
      'crm_ai_draft',
    ]);
  });

  it('POST /api/v1/mcp executes crm_contacts_list inside tenant context', async () => {
    const limit = vi.fn(async () => [
      { id: 'c1', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@corp.test', phone: null, jobTitle: 'CTO', createdAt: '2026-12-01' },
    ]);
    const orderBy = vi.fn(() => ({ limit }));
    const where = vi.fn(() => ({ orderBy }));
    const from = vi.fn(() => ({ where }));
    mockTx.select.mockReturnValue({ from });

    const req = new NextRequest('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'crm_contacts_list', arguments: { limit: 5 } },
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    const parsed = JSON.parse(body.result.content[0].text);
    expect(parsed.count).toBe(1);
    expect(parsed.contacts[0].email).toBe('ada@corp.test');
  });

  it('POST /api/v1/mcp enforces RBAC permission on crm_task_create', async () => {
    mockRequireAuth.mockResolvedValue(
      makeAuthCtx({ isAdmin: false, roleSlug: 'viewer', permissions: { 'contacts.view': true } }),
    );
    mockCreatorAuthority.mockResolvedValue({ roleSlug: 'viewer', isAdmin: false, permissions: { 'contacts.view': true } });
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'crm_task_create', arguments: { title: 'Unauthorized task' } },
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("missing permission 'tasks.create'");
  });

  it('DELETE /api/v1/mcp returns 405 METHOD_NOT_ALLOWED', async () => {
    const req = new NextRequest('http://localhost/api/v1/mcp', { method: 'DELETE' });
    const res = await DELETE(req);
    expect(res.status).toBe(405);
  });

  // ── #4720: AI tools ─────────────────────────────────────────────────
  const CONTACT = '33333333-3333-4333-8333-333333333333';

  function mockContactRead() {
    const limit = vi.fn(async () => [{
      id: CONTACT, firstName: 'Ada', lastName: 'Lovelace', email: 'ada@corp.test',
      companyName: 'Analytical', jobTitle: 'CTO', leadStatus: 'qualified', lifecycleStage: 'lead',
    }]);
    const where = vi.fn(() => ({ limit }));
    const from = vi.fn(() => ({ where }));
    mockTx.select.mockReturnValue({ from });
  }

  async function callTool(name: string, args: Record<string, unknown>) {
    const req = new NextRequest('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }),
    });
    const res = await POST(req);
    const body = await res.json();
    return body.result as { content: [{ text: string }]; isError?: boolean };
  }

  it('crm_ai_summarize returns the model summary when AI answers', async () => {
    mockContactRead();
    vi.mocked(chat).mockResolvedValue({
      text: 'Ada is a qualified CTO at Analytical; follow up with a demo.',
      provider: 'subq', model: 'subq-savant-1.4', tokensIn: 10, tokensOut: 5, latencyMs: 1, fallbacksUsed: 0, activityId: null,
    });
    const result = await callTool('crm_ai_summarize', { entity_type: 'contact', entity_id: CONTACT });
    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed).toMatchObject({ ai: true, summary: expect.stringContaining('qualified CTO') });
    expect(vi.mocked(chat).mock.calls[0]![0]).toMatchObject({ action: 'summarize' });
  });

  it('crm_ai_summarize answers the deterministic fallback when the gateway refuses', async () => {
    mockContactRead();
    const { GatewayError } = await import('@/lib/ai/gateway');
    vi.mocked(chat).mockRejectedValue(new GatewayError('all_providers_failed', 'no provider'));
    const result = await callTool('crm_ai_summarize', { entity_type: 'contact', entity_id: CONTACT });
    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed.ai).toBe(false);
    expect(parsed.summary).toContain('Ada Lovelace');
    expect(parsed.summary).toContain('qualified');
  });

  it('crm_ai_draft answers the deterministic template when the gateway refuses', async () => {
    mockContactRead();
    const { GatewayError } = await import('@/lib/ai/gateway');
    vi.mocked(chat).mockRejectedValue(new GatewayError('no_provider_enabled', 'none'));
    const result = await callTool('crm_ai_draft', { purpose: 'pricing follow-up', contact_id: CONTACT });
    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed.ai).toBe(false);
    expect(parsed.draft).toContain('Hi Ada Lovelace');
    expect(parsed.draft).toContain('pricing follow-up');
  });

  it('refuses the AI tools without ai.use', async () => {
    mockRequireAuth.mockResolvedValue(makeAuthCtx({ isAdmin: false, roleSlug: 'viewer', permissions: {} }));
    mockCreatorAuthority.mockResolvedValue({ roleSlug: 'viewer', isAdmin: false, permissions: {} });
    const result = await callTool('crm_ai_summarize', { entity_type: 'contact', entity_id: CONTACT });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('ai.use');
    expect(vi.mocked(chat)).not.toHaveBeenCalled();
  });
});
