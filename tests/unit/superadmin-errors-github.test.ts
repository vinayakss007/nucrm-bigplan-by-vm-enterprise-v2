/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const { mockRequireAuth, mockLogSuperAdminAction, mockLogError, mockDb } = vi.hoisted(() => ({
  mockRequireAuth: vi.fn(),
  mockLogSuperAdminAction: vi.fn(async () => true),
  mockLogError: vi.fn(async () => undefined),
  mockDb: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('@/lib/auth/middleware', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));
vi.mock('@/lib/audit/super-admin', () => ({
  logSuperAdminAction: (...args: unknown[]) => mockLogSuperAdminAction(...args),
}));
vi.mock('@/lib/errors-server', () => ({
  logError: (...args: unknown[]) => mockLogError(...args),
}));
vi.mock('@/lib/db/rls', () => ({
  withSecurityContext: (fn: (tx: typeof mockDb) => Promise<unknown>) => fn(mockDb),
}));

import {
  buildGitHubNewIssueUrl,
  fileErrorIssue,
  resetIssueCooldown,
  AUTOMATED_ISSUE_LABEL,
} from '@/lib/errors/github-issue';
import { rowToRouteErrorInput, getEffectiveGitHubIssueConfig } from '@/lib/errors/github-config';
import { GET, POST } from '@/app/api/superadmin/errors/github/route';

function makeSelectChain(rows: unknown[]) {
  const limit = vi.fn(async () => rows);
  const orderBy = vi.fn(() => ({ limit }));
  const where = vi.fn(() => ({ limit, orderBy }));
  const from = vi.fn(() => ({ where }));
  return { from, where, orderBy, limit };
}

describe('superadmin errors → GitHub reporting', () => {
  const origToken = process.env.GITHUB_ISSUES_TOKEN;
  const origRepo = process.env.GITHUB_ISSUES_REPO;

  beforeEach(() => {
    vi.clearAllMocks();
    resetIssueCooldown();
    delete process.env.GITHUB_ISSUES_TOKEN;
    delete process.env.GITHUB_ISSUES_REPO;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (origToken !== undefined) process.env.GITHUB_ISSUES_TOKEN = origToken;
    else delete process.env.GITHUB_ISSUES_TOKEN;
    if (origRepo !== undefined) process.env.GITHUB_ISSUES_REPO = origRepo;
    else delete process.env.GITHUB_ISSUES_REPO;
  });

  it('buildGitHubNewIssueUrl builds a pre-filled GitHub new-issue link', () => {
    const url = buildGitHubNewIssueUrl(
      {
        message: 'Connection pool exhausted',
        level: 'fatal',
        context: 'GET /api/superadmin/errors',
        requestId: 'req-42',
      },
      'acme/crm',
    );
    expect(url.startsWith('https://github.com/acme/crm/issues/new?')).toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('title')).toContain('[fatal] GET /api/superadmin/errors');
    expect(parsed.searchParams.get('body')).toContain('Connection pool exhausted');
    expect(parsed.searchParams.get('labels')).toBe(AUTOMATED_ISSUE_LABEL);
  });

  it('fileErrorIssue honors explicit config and skipCooldown/skipLevelFilter', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('/search/issues')) {
        return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ html_url: 'https://github.com/acme/crm/issues/12' }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const first = await fileErrorIssue(
      { message: 'minor warning', level: 'warning', context: 'cron/sync' },
      {
        config: { token: 'ghp_123', repo: 'acme/crm', minLevel: 'error' },
        skipLevelFilter: true,
        skipCooldown: true,
        fetchImpl,
      },
    );
    expect(first.outcome).toBe('created');
    expect(first.url).toBe('https://github.com/acme/crm/issues/12');
  });

  it('rowToRouteErrorInput maps error_logs rows cleanly including info level', () => {
    const mapped = rowToRouteErrorInput({
      id: '11111111-1111-1111-1111-111111111111',
      level: 'info',
      message: 'Webhook retried',
      context: { context: 'webhooks/deliver', requestMethod: 'POST', requestUrl: '/api/webhooks' },
      stack: 'at send (w.ts:10:2)',
    });
    expect(mapped.level).toBe('warning');
    expect(mapped.context).toBe('webhooks/deliver');
    expect(mapped.requestMethod).toBe('POST');
    expect(mapped.requestUrl).toBe('/api/webhooks');
  });

  it('getEffectiveGitHubIssueConfig reads env fallback safely', async () => {
    const cfg = await getEffectiveGitHubIssueConfig({
      GITHUB_ISSUES_TOKEN: 'ghp_abc',
      GITHUB_ISSUES_REPO: 'acme/crm',
      GITHUB_ISSUES_MIN_LEVEL: 'fatal',
    });
    expect(cfg.configured).toBe(true);
    expect(cfg.repo).toBe('acme/crm');
    expect(cfg.minLevel).toBe('fatal');
    expect(cfg.autoReport).toBe(true);
  });

  it('GET /api/superadmin/errors/github forbids non-superadmin users', async () => {
    mockRequireAuth.mockResolvedValue({ userId: 'u1', isSuperAdmin: false });
    const req = new NextRequest('http://localhost/api/superadmin/errors/github');
    const res = await GET(req);
    expect(res.status).toBe(403);
  });

  it('POST /api/superadmin/errors/github returns manual-fallback when token is missing', async () => {
    mockRequireAuth.mockResolvedValue({ userId: 'sa1', isSuperAdmin: true, user: { email: 'sa@test.local' } });
    const row = {
      id: '11111111-1111-1111-1111-111111111111',
      level: 'error',
      message: 'DB timeout',
      stack: null,
      context: { context: 'GET /api/deals' },
      tenantId: null,
      userId: null,
      code: null,
    };
    const chain = makeSelectChain([row]);
    mockDb.select.mockReturnValue({ from: chain.from });

    const req = new NextRequest('http://localhost/api/superadmin/errors/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'report', id: row.id }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.outcome).toBe('manual-fallback');
    expect(data.configured).toBe(false);
    expect(data.fallbackUrl).toContain('https://github.com/');
    expect(data.fallbackUrl).toContain('DB+timeout');
  });

  it('POST /api/superadmin/errors/github files issue and updates error_logs.context when token is configured', async () => {
    process.env.GITHUB_ISSUES_TOKEN = 'ghp_live_test';
    process.env.GITHUB_ISSUES_REPO = 'acme/crm';

    mockRequireAuth.mockResolvedValue({ userId: 'sa1', isSuperAdmin: true, user: { email: 'sa@test.local' } });
    const row = {
      id: '11111111-1111-1111-1111-111111111111',
      level: 'fatal',
      message: 'Pool exhausted',
      stack: 'Error: Pool exhausted',
      context: { context: 'GET /api/superadmin/stats' },
      tenantId: null,
      userId: null,
      code: null,
    };
    const chain = makeSelectChain([row]);
    mockDb.select.mockReturnValue({ from: chain.from });

    const updateWhere = vi.fn(async () => undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    mockDb.update.mockReturnValue({ set: updateSet });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const u = String(input);
        if (u.includes('/search/issues')) {
          return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({ html_url: 'https://github.com/acme/crm/issues/55' }),
        } as unknown as Response;
      }),
    );

    const req = new NextRequest('http://localhost/api/superadmin/errors/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'report', id: row.id }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.outcome).toBe('created');
    expect(data.url).toBe('https://github.com/acme/crm/issues/55');
    expect(updateSet).toHaveBeenCalledTimes(1);
    expect(mockLogSuperAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'error.reported_to_github' }),
    );
  });

  it('POST /api/superadmin/errors/github configure saves repo, minLevel, and autoReport', async () => {
    mockRequireAuth.mockResolvedValue({ userId: 'sa1', isSuperAdmin: true, user: { email: 'sa@test.local' } });
    const onConflictDoUpdate = vi.fn(async () => undefined);
    const values = vi.fn(() => ({ onConflictDoUpdate }));
    mockDb.insert.mockReturnValue({ values });

    const req = new NextRequest('http://localhost/api/superadmin/errors/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'configure',
        repo: 'acme/platform',
        minLevel: 'fatal',
        autoReport: false,
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(mockLogSuperAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'settings.changed' }),
    );
  });
});
