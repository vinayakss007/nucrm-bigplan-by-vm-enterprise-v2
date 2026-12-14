// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — calendar event chips (month/week/day views) and day-number badges
 * were mouse-only div onClicks. Chips contain no nested interactives, so
 * they are now real <button>s ("Edit <type>: <title>") opening the same
 * editor. Day cells contain chips, so the cell stays a div (mouse
 * enhancement, as in #4481's error rows) and the day-number badge becomes
 * the button that selects the day ("Select day <EEEE, MMMM d>").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { format } from 'date-fns';

const state = vi.hoisted(() => ({
  meetings: [] as Record<string, unknown>[],
  tasks: [] as Record<string, unknown>[],
}));
vi.mock('@tanstack/react-query', () => ({
  useQueries: () => [
    { isLoading: false, isError: false, data: { data: state.meetings } },
    { isLoading: false, isError: false, data: { data: state.tasks } },
    { isLoading: false, isError: false, data: { data: [] } },
  ],
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/use-open-create-param', () => ({ useOpenCreateParam: () => {} }));

import CalendarPage from '@/app/tenant/calendar/page';

function seedTodayEvents() {
  const now = new Date();
  const day = format(now, 'yyyy-MM-dd');
  state.meetings = [{ id: 'm1', title: 'Design review', start_time: `${day}T12:00:00.000Z`, contact_name: 'Ada' }];
  state.tasks = [{ id: 't1', title: 'Send invoice', due_date: `${day}T12:00:00.000Z`, priority: 'high', completed: false, contact_name: 'Ada' }];
}

beforeEach(() => { state.meetings = []; state.tasks = []; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('#4393: calendar chips and day badges are keyboard operable', () => {
  it('month view: meeting chip is a button that opens the editor prefilled', () => {
    seedTodayEvents();
    render(<CalendarPage />);
    const chip = screen.getByRole('button', { name: 'Edit meeting: Design review' });
    expect(chip.tagName).toBe('BUTTON');
    expect(chip.className).toContain('focus-visible:ring-2');
    fireEvent.click(chip);
    expect(screen.getByDisplayValue('Design review')).toBeTruthy();
  });

  it('month view: task chip is a button opening the same editor', () => {
    seedTodayEvents();
    render(<CalendarPage />);
    const chip = screen.getByRole('button', { name: 'Edit task: Send invoice' });
    expect(chip.tagName).toBe('BUTTON');
    fireEvent.click(chip);
    expect(screen.getByDisplayValue('Send invoice')).toBeTruthy();
  });

  it('day-number badge is a button that selects that day in the sidebar', () => {
    render(<CalendarPage />);
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() === 15 ? 16 : 15);
    const badge = screen.getByRole('button', { name: `Select day ${format(target, 'EEEE, MMMM d')}` });
    expect(badge.tagName).toBe('BUTTON');
    expect(badge.className).toContain('focus-visible:ring-2');

    const todayName = format(now, 'EEEE, MMM d');
    expect(screen.getAllByRole('heading', { name: todayName }).length).toBeGreaterThan(0);

    fireEvent.click(badge);
    // The selected-day panel renders in both mobile and xl sidebars; both follow.
    expect(screen.getAllByRole('heading', { name: format(target, 'EEEE, MMM d') }).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('heading', { name: todayName })).toHaveLength(0);
  });

  it('week view: chip is a button opening the editor', () => {
    seedTodayEvents();
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole('button', { name: 'week' }));
    const chip = screen.getByRole('button', { name: 'Edit meeting: Design review' });
    expect(chip.tagName).toBe('BUTTON');
    fireEvent.click(chip);
    expect(screen.getByDisplayValue('Design review')).toBeTruthy();
  });

  it('day view: chip is a button opening the editor', () => {
    seedTodayEvents();
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole('button', { name: 'day' }));
    const chip = screen.getByRole('button', { name: 'Edit meeting: Design review' });
    expect(chip.tagName).toBe('BUTTON');
    fireEvent.click(chip);
    expect(screen.getByDisplayValue('Design review')).toBeTruthy();
  });
});
