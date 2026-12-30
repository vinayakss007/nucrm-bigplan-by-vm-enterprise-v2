// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * UX audit (flow ★1) — dashboard rows opened the list page, not the record:
 * every "Closing Soon" deal went to /tenant/deals and every task to
 * /tenant/tasks. The activity feed's "View all" went to /tenant/contacts. The
 * first-run buttons ("Add your first contact", …) went to bare list pages, so
 * the user had to find the create button again.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import DealsClosingWidget from '@/components/tenant/dashboard/widgets/deals-closing-widget';
import TasksWidget from '@/components/tenant/dashboard/widgets/tasks-widget';
import ActivityFeedWidget from '@/components/tenant/dashboard/widgets/activity-feed-widget';
import ContactsRecentWidget from '@/components/tenant/dashboard/widgets/contacts-recent-widget';
import StatsContactsWidget from '@/components/tenant/dashboard/widgets/stats-contacts-widget';
import DashboardClient from '@/components/tenant/dashboard-client';

const base = { tenantId: 't1', userId: 'u1', isAdmin: false };
const hrefOf = (text: string) => screen.getByText(text).closest('a')?.getAttribute('href');

afterEach(() => vi.restoreAllMocks());

describe('dashboard widget rows open their record', () => {
  it('a closing deal opens /tenant/deals/<id>', () => {
    render(<DealsClosingWidget {...base} data={{ items: [{ id: 'd-42', title: 'Acme renewal', stage: 'proposal', value: 1200 }] }} />);
    expect(hrefOf('Acme renewal')).toBe('/tenant/deals/d-42');
    expect(screen.getByText(/All/).closest('a')?.getAttribute('href')).toBe('/tenant/deals');
  });

  it('a task opens /tenant/tasks/<id>', () => {
    render(<TasksWidget {...base} data={{ items: [{ id: 't-7', title: 'Call Ada', priority: 'high', due_date: null }] }} />);
    expect(hrefOf('Call Ada')).toBe('/tenant/tasks/t-7');
  });

  it('the activity feed "View all" opens Activities', () => {
    render(<ActivityFeedWidget {...base} data={{ items: [] }} />);
    expect(screen.getByText(/View all/).closest('a')?.getAttribute('href')).toBe('/tenant/activities');
  });
});

describe('first-run links open the create flow', () => {
  it('"Add your first contact" in the recent-contacts widget opens the create form', () => {
    render(<ContactsRecentWidget {...base} data={{ items: [] }} />);
    expect(hrefOf('Add your first contact →')).toBe('/tenant/contacts?action=create');
  });

  it('the empty contacts stat card links to create; a populated one to the list', () => {
    const { unmount } = render(<StatsContactsWidget {...base} data={{}} />);
    expect(screen.getByText('Get started').closest('a')?.getAttribute('href')).toBe('/tenant/contacts?action=create');
    unmount();
    render(<StatsContactsWidget {...base} data={{ count: 3 }} />);
    expect(screen.getByText('3').closest('a')?.getAttribute('href')).toBe('/tenant/contacts');
  });

  it('the welcome screen buttons point at each create flow', async () => {
    const resp = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      (String(input).includes('stats/contacts') ? resp({ data: { count: 0, companyCount: 0 } }) : resp({ layout: [] })));
    render(<DashboardClient tenantId="t1" userId="u1" planName="pro" isAdmin={false} />);
    await waitFor(() => expect(screen.getByText('Add your first contact')).toBeTruthy());
    expect(hrefOf('Add your first contact')).toBe('/tenant/contacts?action=create');
    expect(hrefOf('Create a deal')).toBe('/tenant/deals?action=create');
    expect(hrefOf('Draft a quote')).toBe('/tenant/quotes?new=1');
    expect(hrefOf('Set up an automation')).toBe('/tenant/automation/builder');
  });
});
