// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4393 — four icon-only buttons on the contact detail page rendered with
 * no accessible name: the back arrow, the edit toggle, the edit-panel
 * close (✕) and the activity-note delete (trash). Each now carries a
 * specific name following the #4470/#4568 convention; the edit toggle
 * additionally declares aria-pressed and flips its name to the cancel
 * action while editing. Behaviour is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));
vi.mock('@/components/tenant/contact-timeline', () => ({ default: () => null }));
vi.mock('@/components/tenant/call-logger', () => ({ CallLogger: () => null, CallLogList: () => null }));

import ContactDetailClient from '@/components/tenant/contact-detail-client';

const contact = {
  id: 'C1', tenant_id: 'T1', created_by: null, assigned_to: null, company_id: null,
  first_name: 'Ada', last_name: 'Lovelace', email: 'ada@x.io', phone: null,
  city: null, country: null, website: null, linkedin_url: null, tags: null, notes: null,
  lead_source: null, lead_status: null, score: 0, lifecycle_stage: null, custom_fields: null,
  is_archived: false, do_not_contact: false,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  company_name: null, assigned_name: null, created_by_name: null,
};

const ownNote = {
  id: 'A1', type: 'note', description: 'Call recap', user_id: 'U1', full_name: 'You',
  created_at: '2026-12-01T10:00:00Z', metadata: null,
};

function mount() {
  return render(
    <ContactDetailClient
      contact={contact}
      initialActivities={[ownNote]}
      deals={[]} tasks={[]} companies={[]} teamMembers={[]}
      permissions={{ canEdit: true, canDelete: true, canAssign: false }}
      userId="U1" callLogs={[]}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('#4393: contact detail icon-only buttons have accessible names', () => {
  it('back and delete-note buttons are named', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Go back' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete note' })).toBeTruthy();
  });

  it('edit toggle is named for its action, pressed while editing, and its panel close is named', () => {
    mount();
    const toggle = screen.getByRole('button', { name: 'Edit contact' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('Edit Contact')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByText('Edit Contact')).toBeTruthy();
    const pressed = screen.getByRole('button', { name: 'Cancel editing contact' });
    expect(pressed.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Close edit contact' }));
    expect(screen.queryByText('Edit Contact')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit contact' }).getAttribute('aria-pressed')).toBe('false');
  });
});
