/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — one AI-proposed CRM write in the approvals queue.
 *
 * Shows exactly what will change (the replayed payload), the record version it
 * was computed against and the model/input summary, so a person approves the
 * change rather than the idea of one. An admin can correct the payload before
 * deciding; the correction is stored on the request (and replayed on approval)
 * and the history is kept as the training signal the issue asks for.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Bot, Loader2, Pencil } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export type AiProposal = {
  action: string;
  action_kind: string;
  summary: string;
  payload: Record<string, unknown>;
  original_payload: Record<string, unknown>;
  base_updated_at: string | null;
  model: string | null;
  input_summary: string | null;
  edited_by: string | null;
  edited_at: string | null;
  edited_reason: string | null;
  edit_count: number;
};

export default function AiProposalCard({
  requestId,
  proposal,
  pending,
  relativeTime,
}: {
  requestId: string;
  proposal: AiProposal;
  pending: boolean;
  /** Formats the edit timestamp; the page owns its hydration-safe clock. */
  relativeTime: (iso: string) => string;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);

  const editMutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => {
      await fetchJsonOrThrow(`/api/tenant/approvals/${requestId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'edit', payload, reason: note.trim() || undefined }),
      });
    },
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ['tenant', 'approvals'] });
    },
  });

  function openEditor() {
    setText(JSON.stringify(proposal.payload, null, 2));
    setNote('');
    setParseError(null);
    editMutation.reset();
    setOpen(true);
  }

  function save() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setParseError('Payload is not valid JSON');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setParseError('Payload must be a JSON object');
      return;
    }
    setParseError(null);
    editMutation.mutate(parsed as Record<string, unknown>);
  }

  return (
    <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 dark:border-violet-900/40 dark:bg-violet-950/20">
      <div className="flex items-center gap-2">
        <p className="text-xs font-semibold text-violet-700 dark:text-violet-300 flex items-center gap-1.5 flex-1 min-w-0">
          <Bot className="w-3.5 h-3.5 shrink-0" />
          AI proposal · {proposal.action_kind.replace(/_/g, ' ')}
        </p>
        {pending && (
          <button
            type="button"
            onClick={openEditor}
            className="inline-flex items-center gap-1 rounded border border-violet-300 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 hover:bg-violet-100 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950/60"
          >
            <Pencil className="w-3 h-3" /> Edit
          </button>
        )}
      </div>
      <p className="text-xs mt-1">{proposal.summary}</p>
      <pre className="mt-1.5 max-h-40 overflow-auto rounded bg-background/80 border border-border/60 p-2 text-[11px] leading-snug">
        {JSON.stringify(proposal.payload, null, 2)}
      </pre>
      <p className="text-[11px] text-muted-foreground mt-1">
        Record version: {proposal.base_updated_at ? new Date(proposal.base_updated_at).toISOString() : 'unknown'}
        {' · '}Model: {proposal.model ?? 'not recorded'}
        {proposal.input_summary && <> · {proposal.input_summary}</>}
      </p>
      {proposal.edited_at && (
        <p className="text-[11px] text-muted-foreground">
          Edited {relativeTime(proposal.edited_at)} ({proposal.edit_count} edit{proposal.edit_count === 1 ? '' : 's'})
          {proposal.edited_reason && <> · {proposal.edited_reason}</>}
        </p>
      )}

      {open && (
        <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
          <DialogContent className="max-w-lg p-5 gap-0">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold">Edit AI proposal</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                The corrected payload is what gets applied on approval; the original is kept in the request history.
              </DialogDescription>
            </DialogHeader>
            <label className="block text-sm mt-3">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Payload (JSON)</span>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={8}
                spellCheck={false}
                className="w-full font-mono text-xs px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
            <label className="block text-sm mt-2">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Why (optional)</span>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={1000}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
            {parseError && <p className="text-xs text-red-600 mt-2">{parseError}</p>}
            {editMutation.error && (
              <p className="text-xs text-red-600 mt-2">{editMutation.error.message || 'Could not save the edit'}</p>
            )}
            <div className="flex justify-end gap-2 pt-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3 py-2 rounded-lg border border-border hover:bg-accent text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={editMutation.isPending}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-medium"
              >
                {editMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Pencil className="w-3.5 h-3.5" />}
                Save correction
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
