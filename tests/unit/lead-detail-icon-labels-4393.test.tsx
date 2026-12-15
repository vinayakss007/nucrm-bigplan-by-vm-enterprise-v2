// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — two icon-only buttons in the lead detail header
 * (components/tenant/lead-detail-client.tsx) had no accessible name: the
 * overflow menu trigger (MoreHorizontal) and the copy-email button beside
 * the address. The trigger is now "Lead actions for <name>" (mirroring the
 * deals-kanban "Deal actions for <title>") and the copy button is
 * "Copy email address", matching its menu twin's "Copy Email" action.
 * Behaviour is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import LeadDetailClient from '@/components/tenant/lead-detail-client';
import toast from 'react-hot-toast';

const lead = { id: 'L1', first_name: 'Ada', last_name: 'Lovelace', lead_status: 'new', email: 'ada@x.io' };

function mount() {
  return render(
    <LeadDetailClient lead={lead} activities={[]} relatedContacts={[]} teamMembers={[]} tenantId="T1" userId="U1" />,
  );
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('#4393: lead detail header icon buttons are named', () => {
  it('overflow menu trigger is named per lead', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Lead actions for Ada Lovelace' })).toBeTruthy();
  });

  it('copy-email button is named and still copies + toasts', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Copy email address' }));
    expect(writeText).toHaveBeenCalledWith('ada@x.io');
    expect(toast.success).toHaveBeenCalledWith('Email copied to clipboard');
  });
});
