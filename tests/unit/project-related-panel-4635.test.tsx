// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4635 — the project Related panel called /api/tenant/projects/:id/related,
 * which was never implemented, so the panel could only ever 404. The generic
 * record-links API already lists, links and unlinks any linkable entity pair;
 * this pins the panel to it instead of a second project-specific source.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';

const PROJECT = '55555555-5555-4555-8555-555555555555';
const LEAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const h = vi.hoisted(() => ({
  fetchJsonSafe: vi.fn(),
  fetchJsonOrThrow: vi.fn(),
  confirmThen: vi.fn(),
}));

vi.mock('@/lib/fetch-json', () => ({
  fetchJsonSafe: h.fetchJsonSafe,
  fetchJsonOrThrow: h.fetchJsonOrThrow,
}));
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmThen: h.confirmThen,
  ConfirmDialog: () => null,
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

import ProjectRelatedPanel from '@/components/tenant/project-related-panel';

beforeEach(() => {
  vi.clearAllMocks();
  h.fetchJsonSafe.mockResolvedValue({
    status: 'ok',
    data: { data: [{ linkId: 'link-1', relation: 'related', entityType: 'lead', entityId: LEAD }] },
  });
  h.fetchJsonOrThrow.mockResolvedValue({ ok: true });
});

describe('ProjectRelatedPanel uses the shared record-links API (#4635)', () => {
  it('lists links through /record-links and labels a record with no name', async () => {
    render(<ProjectRelatedPanel projectId={PROJECT} />);

    await waitFor(() => expect(screen.getByText('lead aaaaaaaa')).toBeTruthy());
    expect(h.fetchJsonSafe).toHaveBeenCalledWith(
      `/api/tenant/record-links?entityType=project&entityId=${PROJECT}`,
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('unlinks through /record-links instead of a project-only route', async () => {
    h.confirmThen.mockImplementation(async (_message: string, action: () => Promise<void>) => action());
    render(<ProjectRelatedPanel projectId={PROJECT} />);

    await waitFor(() => expect(screen.getByLabelText('Unlink lead aaaaaaaa')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Unlink lead aaaaaaaa'));

    await waitFor(() => expect(h.fetchJsonOrThrow).toHaveBeenCalledWith(
      '/api/tenant/record-links?id=link-1',
      { method: 'DELETE' },
    ));
  });

  it('links a record with the project as the from end', async () => {
    render(<ProjectRelatedPanel projectId={PROJECT} />);
    await waitFor(() => expect(screen.getByText('lead aaaaaaaa')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^Link$/ }));
    fireEvent.change(screen.getByPlaceholderText('Record ID (UUID)'), { target: { value: LEAD } });
    fireEvent.submit(screen.getByPlaceholderText('Record ID (UUID)').closest('form')!);

    await waitFor(() => expect(h.fetchJsonOrThrow).toHaveBeenCalledWith(
      '/api/tenant/record-links',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ fromType: 'project', fromId: PROJECT, toType: 'lead', toId: LEAD }),
      }),
    ));
  });
});
