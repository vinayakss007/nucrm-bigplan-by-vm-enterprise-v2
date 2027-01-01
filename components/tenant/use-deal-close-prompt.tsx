/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow, fetchJsonSafe } from '@/lib/fetch-json';
import { navLockReason } from '@/lib/navigation/lock';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { closedByMove, dealClosedActions, showNextStepToast, type DealOutcome } from './next-step-prompts';

/**
 * After a deal moves into a won or lost stage (detail page edit, either kanban),
 * show the next-step toast: "Create invoice" (won, invoices.create only),
 * "Log reason" (lost), "Add follow-up task" and "Open contact".
 *
 * The prompt only follows a move that already succeeded; the won-stage side
 * effects (won_at, webhooks, autoInvoiceOnWon) stay on the server untouched.
 *
 * The invoice permission is read from /api/tenant/me when a deal is won, not on
 * every board render; a failed read hides the action rather than offering a
 * create the server would refuse.
 *
 * The loss reason is `deals.metadata.loss_reason` — the key the bulk
 * `update_field` allowlist and the win/loss report name — picked from the
 * tenant's `loss_reasons` picklist. It is written through that merge-patch
 * action, so the rest of the deal's metadata is not replaced. The move that
 * opened the prompt already needed deals.edit, which the write also needs.
 */

export interface ClosedDeal { id: string; title?: string | null; contactId?: string | null }

interface PicklistEntry { value: string; label: string }

export const LOSS_REASON_FIELD = 'loss_reason';

export async function canCreateInvoices(): Promise<boolean> {
  const me = await fetchJsonSafe<{ is_admin?: boolean; permissions?: Record<string, boolean> | null }>('/api/tenant/me');
  if (me.status !== 'ok') return false;
  return navLockReason({ perm: 'invoices.create' }, {
    hasModule: () => true, isAdmin: !!me.data.is_admin, permissions: me.data.permissions,
  }) === null;
}

export interface DealClosePrompt {
  promptDealClosed: (deal: ClosedDeal, outcome: DealOutcome) => void;
  /**
   * Call after a stage move succeeded. Shows the prompt and returns true when
   * the move closed the deal (so the caller skips its plain "moved" toast).
   */
  promptStageMove: (deal: ClosedDeal, fromStageName: string | null | undefined, toStageName: string | null | undefined) => boolean;
  dialog: ReactNode;
}

/**
 * `navigate` is the caller's router.push. It defaults to a full page load so a
 * board rendered outside the app router (its tests) can still use the prompt.
 */
export function useDealClosePrompt(navigate: (href: string) => void = (href) => window.location.assign(href)): DealClosePrompt {
  const nav = useRef(navigate);
  nav.current = navigate;
  const [lossDeal, setLossDeal] = useState<ClosedDeal | null>(null);
  const [reasons, setReasons] = useState<PicklistEntry[] | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const openLossReason = useCallback(async (deal: ClosedDeal) => {
    setLossDeal(deal); setReason(''); setReasons(null);
    const res = await fetchJsonSafe<{ picklists?: { loss_reasons?: PicklistEntry[] } }>('/api/tenant/admin/picklists');
    setReasons(res.status === 'ok' ? (res.data.picklists?.loss_reasons ?? []) : []);
  }, []);

  const promptDealClosed = useCallback((deal: ClosedDeal, outcome: DealOutcome) => {
    void (async () => {
      const canCreateInvoice = outcome === 'won' ? await canCreateInvoices() : false;
      showNextStepToast({
        id: `deal-closed-${deal.id}`,
        title: outcome === 'won' ? 'Deal won. What next?' : 'Deal marked lost.',
        actions: dealClosedActions({
          outcome, dealId: deal.id, contactId: deal.contactId, canCreateInvoice,
          onLogReason: () => void openLossReason(deal),
        }),
        navigate: (href) => nav.current(href),
      });
    })();
  }, [openLossReason]);

  const promptStageMove = useCallback<DealClosePrompt['promptStageMove']>((deal, from, to) => {
    const outcome = closedByMove(from, to);
    if (outcome) promptDealClosed(deal, outcome);
    return outcome !== null;
  }, [promptDealClosed]);

  const save = async () => {
    if (!lossDeal || !reason) return;
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/deals/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_field', deal_ids: [lossDeal.id], payload: { field_key: LOSS_REASON_FIELD, field_value: reason } }),
      });
      toast.success('Loss reason saved');
      setLossDeal(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save the loss reason');
    } finally {
      setSaving(false);
    }
  };

  const dialog = (
    <Dialog open={lossDeal !== null} onOpenChange={(open) => { if (!open && !saving) setLossDeal(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Why was this deal lost?</DialogTitle>
          <DialogDescription>{lossDeal?.title ? `${lossDeal.title}: ` : ''}the reason feeds win/loss reporting.</DialogDescription>
        </DialogHeader>
        <label htmlFor="deal-loss-reason" className="block text-xs font-medium text-muted-foreground mb-1">Loss reason</label>
        <select
          id="deal-loss-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          disabled={saving || reasons === null}
          className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">{reasons === null ? 'Loading reasons…' : 'Pick a reason'}</option>
          {(reasons ?? []).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
        {reasons !== null && reasons.length === 0 && (
          <p className="text-xs text-muted-foreground">No loss reasons could be loaded. An admin can set them in Settings › Picklists.</p>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={saving} onClick={() => setLossDeal(null)}>Cancel</Button>
          <Button size="sm" disabled={saving || !reason} onClick={() => void save()}>{saving ? 'Saving…' : 'Save reason'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { promptDealClosed, promptStageMove, dialog };
}
