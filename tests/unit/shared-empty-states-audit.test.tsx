// @vitest-environment jsdom
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5342 — about 62 tenant files hand-built their empty state (a grey icon and
 * one line, mostly with no way forward), and 36 messages spoke to developers:
 * "the read returned 2", "the list read back empty", "an empty list here would
 * be a lie". The shared EmptyState now carries the empty branch with a next
 * action; failed reads keep their own error state with a retry (#2829, #2872).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { Phone } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';

afterEach(cleanup);

describe('EmptyState', () => {
  it('compact variant shows title, description and a button that runs the create action', () => {
    const onAction = vi.fn();
    render(<EmptyState compact icon={Phone} title="No calls logged yet" description="Log your first call." actionLabel="Log your first call" onAction={onAction} />);
    expect(screen.getByText('No calls logged yet')).toBeTruthy();
    expect(screen.getByText('Log your first call.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Log your first call' }));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it('links to the create flow when given an href', () => {
    render(<EmptyState type="contacts" />);
    expect(screen.getByRole('link', { name: 'Add Contact' }).getAttribute('href')).toBe('/tenant/contacts?action=create');
  });

  it('colours the call to action with theme tokens, not hard-coded violet', () => {
    const { container } = render(<EmptyState title="No forms yet" actionLabel="Build your first form" onAction={() => {}} />);
    const cta = screen.getByRole('button', { name: 'Build your first form' });
    expect(cta.className).toContain('bg-primary');
    expect(cta.className).toContain('text-primary-foreground');
    expect(container.innerHTML).not.toMatch(/violet-|indigo-/);
  });

  it('renders no button when there is no action to take', () => {
    render(<EmptyState title="Nothing to show" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

const MIGRATED = [
  'app/tenant/invoices/page.tsx',
  'app/tenant/orders/page.tsx',
  'app/tenant/contracts/page.tsx',
  'app/tenant/subscriptions/page.tsx',
  'app/tenant/products/page.tsx',
  'app/tenant/automation/page.tsx',
  'app/tenant/forms/page.tsx',
  'app/tenant/plugins/page.tsx',
  'app/tenant/whatsapp/page.tsx',
  'app/tenant/emails/page.tsx',
  'app/tenant/meetings/page.tsx',
  'app/tenant/follow-ups/page.tsx',
  'app/tenant/documents/page.tsx',
  'app/tenant/sms/page.tsx',
  'app/tenant/services/page.tsx',
  'app/tenant/pipelines/page.tsx',
  'app/tenant/email-templates/page.tsx',
  'app/tenant/custom-entities/page.tsx',
  'app/tenant/calls/page.tsx',
  'app/tenant/quotes/page.tsx',
  'app/tenant/tickets/page.tsx',
];

describe('migrated tenant pages use the shared EmptyState', () => {
  it.each(MIGRATED)('%s', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).toContain("from '@/components/shared/empty-state'");
    expect(src).toMatch(/<EmptyState\b[^>]*\b(onAction|actionHref)=/);
    // Failed reads still have their own error branch with a retry.
    expect(src).toMatch(/InlineErrorState[^>]*onRetry=/s);
  });
});

const REWORDED = [
  ...MIGRATED,
  'app/tenant/calendar/page.tsx',
  'app/tenant/kb/[id]/kb-article-client.tsx',
  'app/tenant/settings/custom-fields/page.tsx',
  'app/tenant/settings/territories/page.tsx',
  'components/tenant/record-picker.tsx',
  'components/tenant/contact-timeline.tsx',
  'components/tenant/deal-timeline.tsx',
  'components/tenant/deal-forecast.tsx',
  'components/tenant/deal-related-panel.tsx',
  'components/tenant/project-related-panel.tsx',
  'components/tenant/projects-data-table.tsx',
  'components/tenant/contacts-client.tsx',
  'components/tenant/companies-data-table.tsx',
  'components/tenant/deals-data-table.tsx',
  'components/tenant/product-entry-client.tsx',
  'components/tenant/sequences-client.tsx',
  'components/tenant/settings/audit-client.tsx',
  'components/tenant/lead-detail-client.tsx',
  'components/tenant/deals-kanban.tsx',
  'components/tenant/tasks-data-table.tsx',
];

/** Strip comments so the check reads only what a user can see. */
const visible = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('user-facing copy has no developer wording', () => {
  it.each(REWORDED)('%s', (file) => {
    const src = visible(readFileSync(file, 'utf8'));
    expect(src).not.toMatch(/would be a lie/);
    expect(src).not.toMatch(/the read returned/);
    expect(src).not.toMatch(/read back empty/);
  });
});
