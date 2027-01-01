// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4710 — the shared record Next Action block must answer "what is next?",
 * distinguish an empty record from a refused read, and link to the record's
 * existing surfaces.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import RecordNextAction from '@/components/tenant/records/record-next-action';

const json = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

type Sources = {
  followUps?: () => Response;
  tasks?: () => Response;
  replies?: () => Response;
};

function mockSources(s: Sources) {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes('/follow-ups')) return s.followUps?.() ?? json({ data: [] });
    if (u.includes('/tasks')) return s.tasks?.() ?? json({ data: [] });
    if (u.includes('/lead-warming/replies')) return s.replies?.() ?? json({ data: [] });
    return json({});
  }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => { vi.unstubAllGlobals(); });

describe('RecordNextAction (#4710)', () => {
  it('shows the earliest follow-up as the next action', async () => {
    mockSources({ followUps: () => json({ data: [{ id: 'f1', title: 'Call back about the quote', dueDate: '2026-12-15T10:00:00Z' }] }) });
    render(<RecordNextAction entityType="contact" entityId="c1" contactId="c1" />);

    await waitFor(() => expect(screen.getByText('Call back about the quote')).toBeTruthy());
    expect(screen.getByText('Open').closest('a')?.getAttribute('href')).toBe('/tenant/follow-ups');
    expect(screen.queryByText('Nothing needs you on this record right now.')).toBeNull();
  });

  it('surfaces a warming reply waiting for an answer with a reply CTA', async () => {
    mockSources({
      replies: () => json({ data: [{ id: 'r1', intent: 'interested', aiSummary: 'wants pricing', requiresFollowUp: true, followUpCreated: false }] }),
    });
    render(<RecordNextAction entityType="contact" entityId="c1" contactId="c1" contactEmail="ada@example.com" />);

    await waitFor(() => expect(screen.getByText('Reply waiting')).toBeTruthy());
    expect(screen.getByText('wants pricing')).toBeTruthy();
    expect(screen.getByText('Reply').closest('a')?.getAttribute('href')).toBe('mailto:ada@example.com');
  });

  it('reports an honestly empty record', async () => {
    mockSources({});
    render(<RecordNextAction entityType="deal" entityId="d1" />);

    await waitFor(() => expect(screen.getByText(/Nothing needs you on this record right now/)).toBeTruthy());
  });

  it('names a refused source instead of showing nothing to do', async () => {
    mockSources({ followUps: () => json({ error: 'Internal server error' }, 500) });
    render(<RecordNextAction entityType="contact" entityId="c1" contactId="c1" />);

    await waitFor(() => expect(screen.getByText(/Could not load a source/)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/Nothing needs you on this record right now/)).toBeNull();
  });

  it('a source the role may not read (403) is not reported as a failure (flow review)', async () => {
    mockSources({ replies: () => json({ ok: false, error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403) });
    render(<RecordNextAction entityType="contact" entityId="c1" contactId="c1" />);

    await waitFor(() => expect(screen.getByText(/Nothing needs you on this record right now/)).toBeTruthy());
    expect(screen.queryByText(/could not load/i)).toBeNull();
  });

  it("opens the next task itself, not the task list", async () => {
    mockSources({ tasks: () => json({ data: [{ id: 't9', title: 'Call back', due_date: '2026-01-02T10:00:00Z', completed: false }] }) });
    render(<RecordNextAction entityType="contact" entityId="c1" contactId="c1" />);

    await waitFor(() => expect(screen.getByText('Call back')).toBeTruthy());
    expect(screen.getByText('Open').closest('a')?.getAttribute('href')).toBe('/tenant/tasks/t9');
  });
});
