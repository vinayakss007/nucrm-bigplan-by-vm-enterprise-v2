// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  usePathname: () => '/portal',
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import PortalHeader from '@/components/portal/portal-header';

const session = {
  email: 'ada@x.io', name: 'Ada',
  permissions: { quotes: true, invoices: true, cases: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem('portal_session', JSON.stringify(session));
});
afterEach(() => vi.unstubAllGlobals());

describe('#4121: portal navigation is reachable on mobile', () => {
  it('opens a labelled drawer with the same navigation links', () => {
    render(<PortalHeader />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Portal navigation' });
    expect(drawer).toBeTruthy();
    for (const label of ['Home', 'Tickets', 'Invoices', 'Quotes', 'Help']) {
      expect(drawer.textContent).toContain(label);
    }
  });

  it('closes the drawer from its close button', () => {
    render(<PortalHeader />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close navigation' }));
    expect(screen.queryByRole('dialog', { name: 'Portal navigation' })).toBeNull();
  });
});
