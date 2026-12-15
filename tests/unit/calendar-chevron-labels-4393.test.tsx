// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — the calendar's previous/next chevron buttons were icon-only with
 * no accessible name. They now name the period they move to, dynamically by
 * view mode ("Previous month" / "Next week" / "Next day", …), since one
 * pair of buttons serves all three views. Behaviour is unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { addDays, addMonths, addWeeks, endOfWeek, format, startOfWeek, subDays, subMonths } from 'date-fns';

vi.mock('@tanstack/react-query', () => ({
  useQueries: () => [0, 1, 2].map(() => ({ isLoading: false, isError: false, data: { data: [] } })),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/use-open-create-param', () => ({ useOpenCreateParam: () => {} }));

import CalendarPage from '@/app/tenant/calendar/page';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const headingText = () => screen.getByRole('heading', { level: 2 }).textContent;

describe('#4393: calendar prev/next chevrons are named per view mode', () => {
  it('month view: "Previous month" / "Next month" move the heading month', () => {
    render(<CalendarPage />);
    const now = new Date();
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeTruthy();
    expect(headingText()).toBe(format(now, 'MMMM yyyy'));

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(headingText()).toBe(format(subMonths(now, 1), 'MMMM yyyy'));

    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(headingText()).toBe(format(now, 'MMMM yyyy'));

    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(headingText()).toBe(format(addMonths(now, 1), 'MMMM yyyy'));
  });

  it('week view: chevrons rename to week steps and move the week range', () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole('button', { name: 'week' }));
    const now = new Date();
    const range = (d: Date) =>
      `${format(startOfWeek(d, { weekStartsOn: 0 }), 'MMM d')} - ${format(endOfWeek(d, { weekStartsOn: 0 }), 'MMM d, yyyy')}`;
    expect(headingText()).toBe(range(now));
    expect(screen.getByRole('button', { name: 'Previous week' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next week' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(headingText()).toBe(range(addWeeks(now, 1)));
  });

  it('day view: chevrons rename to day steps and move the day heading', () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByRole('button', { name: 'day' }));
    const now = new Date();
    expect(headingText()).toBe(format(now, 'EEEE, MMMM d, yyyy'));
    expect(screen.getByRole('button', { name: 'Previous day' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next day' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(headingText()).toBe(format(subDays(now, 1), 'EEEE, MMMM d, yyyy'));
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    expect(headingText()).toBe(format(now, 'EEEE, MMMM d, yyyy'));
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }));
    expect(headingText()).toBe(format(addDays(now, 1), 'EEEE, MMMM d, yyyy'));
  });
});
