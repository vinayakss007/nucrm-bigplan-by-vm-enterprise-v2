// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4847 — changing a member's role always 400'd.
 *
 * The page posted `{ action: 'change_role', roleSlug }`, but
 * `PATCH /api/tenant/members` validates with `updateMemberSchema`
 * (`lib/api/schemas/admin.ts:56-62`, which declares `role_slug`) and reads
 * `role_slug` from the parsed body. `roleSlug` is an unknown key, zod strips
 * it, and the handler answers 400 "roleSlug required". The route test
 * `members-change-role-stale-409-3079.test.ts` posts `role_slug` directly, so
 * it never saw the UI's wire key.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: (_msg: string, action: () => Promise<void> | void) => action(),
}));
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

import TeamSettingsClient from '@/components/tenant/settings/team-client';

const members = [
  { id: 'm1', user_id: 'u1', full_name: 'Ada Sales', email: 'ada@corp.test', role_slug: 'sales_rep', role_name: 'Sales Rep', joined_at: '2026-01-05T00:00:00.000Z' },
  { id: 'm2', user_id: 'u2', full_name: 'Ravi Admin', email: 'ravi@corp.test', role_slug: 'admin', role_name: 'Admin', joined_at: '2026-02-05T00:00:00.000Z' },
];
const roles = [
  { id: 'r1', slug: 'sales_rep', name: 'Sales Rep' },
  { id: 'r2', slug: 'admin', name: 'Admin' },
];

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function renderClient() {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/tenant/members' && init?.method === 'PATCH') return jsonResponse({ ok: true });
    if (url === '/api/tenant/members') return jsonResponse({ data: members, invitations: [], tenantId: 't1' });
    return jsonResponse({ data: [] });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <TeamSettingsClient
      members={members as never}
      invitations={[] as never}
      roles={roles as never}
      _tenantId="t1"
      currentUserId="u2"
    />,
  );
  return fetchMock;
}

describe('changing a member role posts the key the route validates (#4847)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends role_slug, not roleSlug', async () => {
    const fetchMock = renderClient();

    const select = screen.getAllByRole('combobox').find(el => (el as HTMLSelectElement).value === 'sales_rep');
    expect(select, document.body.textContent).toBeTruthy();
    fireEvent.change(select!, { target: { value: 'admin' } });

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([url, init]) =>
        String(url) === '/api/tenant/members' && (init as RequestInit | undefined)?.method === 'PATCH');
      expect(patch, 'no PATCH /api/tenant/members was sent').toBeTruthy();
      expect(JSON.parse(String((patch![1] as RequestInit).body))).toMatchObject({
        action: 'change_role',
        role_slug: 'admin',
      });
    });
  });
});
