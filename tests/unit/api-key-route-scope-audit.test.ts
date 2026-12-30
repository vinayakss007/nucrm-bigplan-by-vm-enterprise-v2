/**
 * API keys on /api/tenant/* are checked against their scopes (audit 2026-12-30, finding 2).
 *
 * requireAuth used to return the key context with no scope check, so the many
 * tenant routes that call only requireAuth accepted any key. A `leads:read` key
 * could regenerate the owner's 2FA backup codes.
 *
 * Proprietary & confidential. NuCRM Enterprise — Property of abetworks.in.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiKeyRouteRule, apiKeyRouteDenial } from '@/lib/auth/api-key-route-scope';
import { FULL_ACCESS_MARKER } from '@/lib/auth/api-key';
import type { AuthContext } from '@/lib/auth/middleware';

const ROOT = join(import.meta.dirname!, '../..');

const key = (perms: Record<string, boolean>): AuthContext =>
  ({ userId: 'u', tenantId: 't', roleSlug: 'api', permissions: perms, isAdmin: false, isSuperAdmin: false, authMethod: 'api_key' }) as AuthContext;
const session = (): AuthContext =>
  ({ userId: 'u', tenantId: 't', roleSlug: 'member', permissions: {}, isAdmin: false, isSuperAdmin: false, authMethod: 'jwt' }) as AuthContext;

async function code(res: Response | null) {
  return res ? ((await res.json()) as { code?: string }).code : null;
}

describe('apiKeyRouteRule', () => {
  it('maps the record families to read for safe methods and write otherwise', () => {
    for (const fam of ['leads', 'contacts', 'deals', 'tasks', 'companies']) {
      expect(apiKeyRouteRule(`/api/tenant/${fam}`, 'GET')).toEqual({ kind: 'scope', scope: `${fam}:read` });
      expect(apiKeyRouteRule(`/api/tenant/${fam}/abc/notes`, 'HEAD')).toEqual({ kind: 'scope', scope: `${fam}:read` });
      for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        expect(apiKeyRouteRule(`/api/tenant/${fam}/abc`, m)).toEqual({ kind: 'scope', scope: `${fam}:write` });
      }
    }
  });

  it('maps /api/tenant/ai/** to ai:use', () => {
    expect(apiKeyRouteRule('/api/tenant/ai', 'POST')).toEqual({ kind: 'scope', scope: 'ai:use' });
    expect(apiKeyRouteRule('/api/tenant/ai/summarize', 'POST')).toEqual({ kind: 'scope', scope: 'ai:use' });
  });

  it('always refuses account-security routes', () => {
    for (const p of ['2fa/backup-codes', '2fa/setup', '2fa/verify', 'api-keys', 'members', 'billing', 'user/preferences', 'ai-keys', 'me', 'roles', 'security/ip-whitelist']) {
      expect(apiKeyRouteRule(`/api/tenant/${p}`, 'POST'), p).toEqual({ kind: 'denied', reason: 'account_security' });
    }
  });

  it('refuses every other tenant family, and look-alike names', () => {
    for (const p of ['whatsapp/messages', 'notifications', 'documents', 'invoices', 'contactsx', 'leads-import', 'ai-keys']) {
      expect(apiKeyRouteRule(`/api/tenant/${p}`, 'GET').kind, p).toBe('denied');
    }
  });

  it('does not apply outside /api/tenant/ (v1 routes and MCP check their own scopes)', () => {
    expect(apiKeyRouteRule('/api/v1/contacts', 'GET')).toEqual({ kind: 'not_applicable' });
    expect(apiKeyRouteRule('/api/v1/mcp', 'POST')).toEqual({ kind: 'not_applicable' });
  });
});

describe('apiKeyRouteDenial', () => {
  it('lets a key through only with the matching scope', async () => {
    expect(apiKeyRouteDenial(key({ 'contacts:read': true }), '/api/tenant/contacts', 'GET')).toBeNull();
    expect(apiKeyRouteDenial(key({ 'contacts:all': true }), '/api/tenant/contacts/1', 'PATCH')).toBeNull();
    expect(apiKeyRouteDenial(key({ 'ai:use': true }), '/api/tenant/ai/draft', 'POST')).toBeNull();
    const res = apiKeyRouteDenial(key({ 'contacts:read': true }), '/api/tenant/contacts', 'POST');
    expect(res?.status).toBe(403);
    expect(await code(res)).toBe('API_KEY_SCOPE_DENIED');
    expect(apiKeyRouteDenial(key({ 'leads:read': true }), '/api/tenant/deals', 'GET')?.status).toBe(403);
  });

  it('a leads:read key cannot regenerate backup codes (the finding)', async () => {
    const res = apiKeyRouteDenial(key({ 'leads:read': true }), '/api/tenant/2fa/backup-codes', 'POST');
    expect(res?.status).toBe(403);
    expect(await code(res)).toBe('API_KEY_SCOPE_DENIED');
  });

  it('a full-access key reaches the record and AI families but nothing else', () => {
    const full = key({ [FULL_ACCESS_MARKER]: true });
    expect(apiKeyRouteDenial(full, '/api/tenant/deals/1', 'DELETE')).toBeNull();
    expect(apiKeyRouteDenial(full, '/api/tenant/ai/score', 'POST')).toBeNull();
    for (const p of ['/api/tenant/2fa/backup-codes', '/api/tenant/members', '/api/tenant/api-keys', '/api/tenant/whatsapp/messages']) {
      expect(apiKeyRouteDenial(full, p, 'GET')?.status, p).toBe(403);
    }
  });

  it('never affects session auth', () => {
    expect(apiKeyRouteDenial(session(), '/api/tenant/2fa/backup-codes', 'POST')).toBeNull();
    expect(apiKeyRouteDenial(session(), '/api/tenant/whatsapp/messages', 'GET')).toBeNull();
  });
});

describe('requireAuth wiring', () => {
  it('checks the key before setting the tenant context', () => {
    const src = readFileSync(join(ROOT, 'lib/auth/middleware.ts'), 'utf8');
    const denial = src.indexOf('apiKeyRouteDenial(apiKeyCtx');
    const setCtx = src.indexOf('await setTenantContext(apiKeyCtx.tenantId');
    expect(denial).toBeGreaterThan(0);
    expect(denial).toBeLessThan(setCtx);
  });
});
