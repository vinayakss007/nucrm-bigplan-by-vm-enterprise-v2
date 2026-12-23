// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * The announcement banner is dismissible and silent on failure.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const H = vi.hoisted(() => ({
  result: {} as Record<string, unknown>,
}));

vi.mock('@/lib/query/client', () => ({ useApiQuery: () => H.result }));

import AnnouncementBanner from '@/components/tenant/announcement-banner';

afterEach(cleanup);

const rows = [
  { id: 'a1', title: 'Maintenance on Sunday', content: 'Invoices may be slow.', type: 'warning' },
  { id: 'a2', title: 'New AI draft', content: 'Try it from a contact.', type: 'feature' },
];

describe('AnnouncementBanner', () => {
  it('renders each active announcement and dismisses one at a time', () => {
    H.result = { data: { data: rows }, error: null };
    render(<AnnouncementBanner />);

    expect(screen.getByText('Maintenance on Sunday')).toBeTruthy();
    expect(screen.getByText('New AI draft')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss announcement Maintenance on Sunday' }));

    expect(screen.queryByText('Maintenance on Sunday')).toBeNull();
    expect(screen.getByText('New AI draft')).toBeTruthy();
  });

  it('renders nothing when the read failed', () => {
    H.result = { data: undefined, error: new Error('offline') };
    const { container } = render(<AnnouncementBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when there is nothing to say', () => {
    H.result = { data: { data: [] }, error: null };
    const { container } = render(<AnnouncementBanner />);
    expect(container.firstChild).toBeNull();
  });
});
