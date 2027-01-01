/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import toast from 'react-hot-toast';
import { X } from 'lucide-react';
import { isLostStageName, isWonStageName } from '@/lib/deals/won-stage';

/**
 * "What next?" prompts after a lead is converted or a deal is closed (UX audit,
 * flow item 7). Before this the user got a bare "Lead converted" / "Deal moved
 * to Won" toast and had to find the next screen alone.
 *
 * The prompt is a react-hot-toast success toast (role="status", polite live
 * region) with a row of action buttons and a labelled dismiss button. It stays
 * up long enough to act on (hover pauses it) and Escape closes it. Pure helpers
 * build the actions so the rules are testable without rendering a page.
 */

export interface NextStepAction {
  label: string;
  /** Navigate here when chosen. */
  href?: string;
  /** Or run this instead (for in-page dialogs). */
  onClick?: () => void;
}

export const NEXT_STEP_TOAST_DURATION = 15_000;

/** The task list opens its create form (?action=create) prefilled with these links. */
export function taskCreateHref(rel: { deal_id?: string | null; contact_id?: string | null }): string {
  const p = new URLSearchParams({ action: 'create' });
  if (rel.deal_id) p.set('deal_id', rel.deal_id);
  if (rel.contact_id) p.set('contact_id', rel.contact_id);
  return `/tenant/tasks?${p}`;
}

/** The invoice list opens its create form; `contactId` is the prefill it already reads. */
export function invoiceCreateHref(contactId?: string | null): string {
  const p = new URLSearchParams({ action: 'create' });
  if (contactId) p.set('contactId', contactId);
  return `/tenant/invoices?${p}`;
}

/**
 * Task-form prefill from `?action=create&deal_id=&contact_id=` (see taskCreateHref). An id the
 * form cannot show (not among its dropdown options) is dropped, so the form never
 * submits a link the user cannot see.
 */
export function taskPrefillFromSearch(
  search: string,
  options: { contactIds: readonly string[]; dealIds: readonly string[] },
): { contact_id?: string; deal_id?: string } {
  const p = new URLSearchParams(search);
  const out: { contact_id?: string; deal_id?: string } = {};
  if (p.get('action') !== 'create') return out; // only a create link prefills, not a filtered list URL
  const c = p.get('contact_id');
  const d = p.get('deal_id');
  if (c && options.contactIds.includes(c)) out.contact_id = c;
  if (d && options.dealIds.includes(d)) out.deal_id = d;
  return out;
}

export function leadConvertedActions(r: { contactId?: string | null; dealId?: string | null }): NextStepAction[] {
  const out: NextStepAction[] = [];
  if (r.dealId) out.push({ label: 'Open deal', href: `/tenant/deals/${r.dealId}` });
  if (r.contactId) out.push({ label: 'Open contact', href: `/tenant/contacts/${r.contactId}` });
  if (r.contactId || r.dealId) out.push({ label: 'Add follow-up task', href: taskCreateHref({ deal_id: r.dealId, contact_id: r.contactId }) });
  return out;
}

export type DealOutcome = 'won' | 'lost';

/** Won / lost by the same stage-name rules the server's side effects use (#658, #3118). */
export function dealOutcome(stageName: string | null | undefined): DealOutcome | null {
  if (isWonStageName(stageName)) return 'won';
  if (isLostStageName(stageName)) return 'lost';
  return null;
}

/** The outcome of a stage move, or null when the deal was already in that outcome or the move is not a close. */
export function closedByMove(fromStageName: string | null | undefined, toStageName: string | null | undefined): DealOutcome | null {
  const to = dealOutcome(toStageName);
  return to && dealOutcome(fromStageName) !== to ? to : null;
}

export function dealClosedActions(r: {
  outcome: DealOutcome;
  dealId: string;
  contactId?: string | null;
  canCreateInvoice: boolean;
  /** Present only when the user can record a loss reason. */
  onLogReason?: () => void;
}): NextStepAction[] {
  const out: NextStepAction[] = [];
  if (r.outcome === 'won' && r.canCreateInvoice) out.push({ label: 'Create invoice', href: invoiceCreateHref(r.contactId) });
  if (r.outcome === 'lost' && r.onLogReason) out.push({ label: 'Log reason', onClick: r.onLogReason });
  out.push({ label: 'Add follow-up task', href: taskCreateHref({ deal_id: r.dealId, contact_id: r.contactId }) });
  if (r.contactId) out.push({ label: 'Open contact', href: `/tenant/contacts/${r.contactId}` });
  return out;
}

export function showNextStepToast(opts: {
  id: string;
  title: string;
  actions: NextStepAction[];
  navigate: (href: string) => void;
}): string {
  const { title, actions, navigate } = opts;
  return toast.success(
    (t) => (
      <div
        className="flex flex-col gap-2 min-w-0"
        data-testid="next-step-toast"
        onKeyDown={(e) => { if (e.key === 'Escape') toast.dismiss(t.id); }}
      >
        <div className="flex items-start gap-3">
          <span className="font-medium flex-1">{title}</span>
          <button
            type="button"
            aria-label="Dismiss"
            className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => toast.dismiss(t.id)}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        {actions.length > 0 && (
          <div role="group" aria-label="Next steps" className="flex flex-wrap gap-2">
            {actions.map((a) => (
              <button
                key={a.label}
                type="button"
                className="rounded-md border border-border px-2.5 py-1 text-xs font-semibold hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  toast.dismiss(t.id);
                  if (a.href) navigate(a.href);
                  else a.onClick?.();
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    ),
    { id: opts.id, duration: NEXT_STEP_TOAST_DURATION },
  );
}

/**
 * After a successful convert: keep the existing redirect to the contact and
 * offer the deal (when one was created), the contact and a follow-up task.
 * `deal_id` is already part of the convert response (null when no deal).
 */
export function promptLeadConverted(
  data: { contact_id?: string | null; deal_id?: string | null; message?: string },
  navigate: (href: string) => void,
): void {
  const title = data.message || 'Lead converted';
  const actions = leadConvertedActions({ contactId: data.contact_id, dealId: data.deal_id });
  showNextStepToast({ id: `lead-converted-${data.contact_id ?? 'x'}`, title: `${title.replace(/\.?$/, '.')} What next?`, actions, navigate });
  if (data.contact_id) navigate(`/tenant/contacts/${data.contact_id}`);
}
