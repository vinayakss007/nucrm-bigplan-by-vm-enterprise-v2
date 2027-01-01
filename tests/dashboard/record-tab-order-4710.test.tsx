// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4710 acceptance item 4 — the contact, lead and deal record pages must share
 * one documented tab order: Overview → Conversation → Tasks/Follow-ups →
 * Related → History, with entity-specific tabs after the standard slots.
 *
 * The order is asserted from the rendered tab bar (each tab carries
 * `data-tab`), not from a constant the page and the test both read, so moving
 * a tab in the page fails here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn() }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }));
vi.mock('@/components/tenant/contact-timeline', () => ({ default: () => null }));
vi.mock('@/components/tenant/call-logger', () => ({ CallLogger: () => null, CallLogList: () => null }));
vi.mock('@/components/documents/documents-panel', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-related-panel', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-timeline', () => ({ default: () => null }));
vi.mock('@/components/tenant/deal-forecast', () => ({ default: () => null }));

import ContactDetailClient from '@/components/tenant/contact-detail-client';
import LeadDetailClient from '@/components/tenant/lead-detail-client';
import DealDetailClient from '@/components/tenant/deal-detail-client';
import { RECORD_TAB_ORDER } from '@/components/tenant/records/record-tab-order';

const contact = {
  id: 'C1', tenant_id: 'T1', created_by: null, assigned_to: null, company_id: null,
  first_name: 'Ada', last_name: 'Lovelace', email: 'ada@x.io', phone: null,
  city: null, country: null, website: null, linkedin_url: null, tags: null, notes: null,
  lead_source: null, lead_status: null, score: 0, lifecycle_stage: null, custom_fields: null,
  is_archived: false, do_not_contact: false,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  company_name: null, assigned_name: null, created_by_name: null,
};

const tabIds = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-tab]')).map((el) => el.getAttribute('data-tab'));

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    { ok: true, status: 200, json: async () => ({ data: [] }) } as Response,
  );
});
afterEach(() => vi.restoreAllMocks());

describe('record tab order (#4710)', () => {
  it('documents the canonical order', () => {
    expect(RECORD_TAB_ORDER).toEqual(['overview', 'conversation', 'tasks', 'followups', 'related', 'history']);
  });

  it('contact: Conversation → Tasks → Follow-ups → related records → History', () => {
    const { container } = render(
      <ContactDetailClient
        contact={contact}
        initialActivities={[]}
        deals={[]}
        tasks={[]}
        companies={[]}
        teamMembers={[]}
        permissions={{ canEdit: false, canDelete: false, canAssign: false }}
        userId="U1"
        callLogs={[]}
      />,
    );

    expect(tabIds(container)).toEqual([
      'activity', 'emails', 'tasks', 'followups', 'leads', 'deals', 'tickets', 'calls', 'billing', 'history',
    ]);
    expect(screen.getByRole('button', { name: /^Conversation/ })).toBeTruthy();
  });

  it('lead: Overview → Conversation → related', () => {
    const { container } = render(
      <LeadDetailClient
        lead={{ id: 'L1', first_name: 'Ada', last_name: 'Lovelace', lead_status: 'new' }}
        activities={[]}
        relatedContacts={[]}
        teamMembers={[]}
        tenantId="T1"
        userId="U1"
      />,
    );

    expect(tabIds(container)).toEqual(['overview', 'activities', 'notes']);
    expect(screen.getByRole('button', { name: /^Conversation/ })).toBeTruthy();
  });

  it('deal: Overview → Conversation → Tasks → Related → History → entity-specific', () => {
    const { container } = render(
      <DealDetailClient
        deal={{ id: 'D1', title: 'Renewal' }}
        tasks={[]}
        activities={[]}
        permissions={{ canEdit: true, canDelete: false, canViewValue: true }}
        tenantId="T1"
        userId="U1"
      />,
    );

    expect(tabIds(container)).toEqual([
      'overview', 'activities', 'tasks', 'related', 'timeline', 'forecast', 'documents',
    ]);
    expect(screen.getByRole('button', { name: /^Conversation/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Tasks/ })).toBeTruthy();
  });
});
