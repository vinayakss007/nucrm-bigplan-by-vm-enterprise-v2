// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GettingStartedCard from '@/components/tenant/dashboard/getting-started-card';
import {
  buildGettingStartedState,
  GETTING_STARTED_DISMISSED,
  gettingStartedSkipKey,
} from '@/lib/onboarding/getting-started';

const emptyFacts = { profileComplete: false, contacts: 0, deals: 0, mailboxConnected: false, teammates: 1 };

const state = (recorded: Iterable<string>) => buildGettingStartedState(emptyFacts, new Set(recorded));

const jsonResponse = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

function mockApi(handlers: { get: () => Response; patch?: (body: unknown) => Response }) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return handlers.get();
    return handlers.patch?.(JSON.parse(String(init?.body ?? '{}'))) ?? jsonResponse({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GettingStartedCard (#4711)', () => {
  it('a new workspace sees the checklist with links to existing pages', async () => {
    mockApi({ get: () => jsonResponse({ completed: false, getting_started: state([]) }) });
    render(<GettingStartedCard />);

    await waitFor(() => expect(screen.getByText('Getting started')).toBeTruthy());
    expect(screen.getByText('0 of 5 done')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Add contacts/ }).getAttribute('href')).toBe('/tenant/contacts');
    expect(screen.getAllByRole('button', { name: 'Skip' })).toHaveLength(5);
  });

  it('a completed workspace does not see the card', async () => {
    mockApi({ get: () => jsonResponse({ completed: true, getting_started: state([]) }) });
    const { container } = render(<GettingStartedCard />);
    await waitFor(() => expect(screen.queryByText('Getting started')).toBeNull());
    expect(container.innerHTML).toBe('');
  });

  it('dismissed and all-done states also hide it', async () => {
    mockApi({ get: () => jsonResponse({ completed: false, getting_started: state([GETTING_STARTED_DISMISSED]) }) });
    const { container } = render(<GettingStartedCard />);
    await waitFor(() => expect(container.innerHTML).toBe(''));

    cleanup();
    mockApi({
      get: () => jsonResponse({
        completed: false,
        getting_started: buildGettingStartedState(
          { profileComplete: true, contacts: 1, deals: 1, mailboxConnected: true, teammates: 2 }, new Set()),
      }),
    });
    const second = render(<GettingStartedCard />);
    await waitFor(() => expect(second.container.innerHTML).toBe(''));
  });

  it('Skip records the step and reloads the checklist', async () => {
    let current = state([]);
    const patched: unknown[] = [];
    const fetchMock = mockApi({
      get: () => jsonResponse({ completed: false, getting_started: current }),
      patch: (body) => {
        patched.push(body);
        current = state([gettingStartedSkipKey('contacts')]);
        return jsonResponse({ ok: true });
      },
    });
    render(<GettingStartedCard />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Skip' })).toHaveLength(5));

    fireEvent.click(screen.getAllByRole('button', { name: 'Skip' })[1]!);

    await waitFor(() => expect(patched).toEqual([{ step: gettingStartedSkipKey('contacts') }]));
    await waitFor(() => expect(screen.getByText('Skipped')).toBeTruthy());
    const methods = fetchMock.mock.calls.map((c) => ((c[1] as RequestInit | undefined)?.method ?? 'GET'));
    expect(methods).toEqual(['GET', 'PATCH', 'GET']);
  });

  it('a refused read is shown as a failure, not as an empty checklist', async () => {
    mockApi({ get: () => jsonResponse({ error: 'Failed to load onboarding progress' }, 500) });
    render(<GettingStartedCard />);

    await waitFor(() => expect(screen.getByText(/Could not load your getting-started checklist/)).toBeTruthy());
    expect(screen.queryByText('Getting started')).toBeNull();
    expect(screen.queryByText('0 of 5 done')).toBeNull();
  });
});
