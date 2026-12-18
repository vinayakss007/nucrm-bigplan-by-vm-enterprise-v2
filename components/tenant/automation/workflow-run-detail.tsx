/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * One workflow run, opened from the run history (#4737).
 *
 * Reads GET /api/tenant/workflows/executions/:id and, when the run has
 * reversible actions, offers POST to the same path to undo them. Irreversible
 * actions (a sent email, a delivered webhook) are labelled as such before the
 * button is pressed, not discovered afterwards.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { formatDateTimeShort } from '@/lib/utils';
import {
  CheckCircle2, ChevronRight, Clock, MinusCircle, Undo2, XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { UndoSummary } from '@/lib/automation/workflow-undo';

interface ActionRow {
  id: string;
  actionType: string;
  status: string;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  undo: { kind: 'reversible' | 'irreversible' | 'unavailable' | 'none' | 'undone'; reason?: string };
  undone: boolean;
}

interface ExecutionDetail {
  execution: {
    id: string;
    workflowId: string;
    workflowName: string | null;
    status: string;
    contactId: string | null;
    errorMessage: string | null;
    startedAt: string | null;
    completedAt: string | null;
    undo: Record<string, unknown>;
  };
  actions: ActionRow[];
  logs: {
    id: string;
    message: string;
    level: string | null;
    stepName: string | null;
    createdAt: string | null;
  }[];
}

function statusIcon(status: string) {
  if (status === 'success' || status === 'completed') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />;
  if (status === 'failed' || status === 'error') return <XCircle className="w-3.5 h-3.5 text-red-600" />;
  if (status === 'skipped' || status === 'cancelled') return <MinusCircle className="w-3.5 h-3.5 text-muted-foreground" />;
  return <Clock className="w-3.5 h-3.5 text-amber-600" />;
}

function undoLabel(action: ActionRow): { text: string; className: string } {
  switch (action.undo.kind) {
    case 'undone':
      return { text: 'Undone', className: 'text-muted-foreground' };
    case 'reversible':
      return { text: 'Can be undone', className: 'text-emerald-700 dark:text-emerald-400' };
    case 'irreversible':
      return { text: `Irreversible${action.undo.reason ? `: ${action.undo.reason}` : ''}`, className: 'text-amber-700 dark:text-amber-400' };
    case 'unavailable':
      return { text: `No undo data${action.undo.reason ? `: ${action.undo.reason}` : ''}`, className: 'text-amber-700 dark:text-amber-400' };
    default:
      return { text: 'No undo', className: 'text-muted-foreground' };
  }
}

export function WorkflowRunDetail({ executionId, onChanged }: {
  executionId: string;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['tenant', 'workflow', 'execution', executionId] as const;
  const { data, isLoading, error, refetch } = useApiQuery<{ data: ExecutionDetail }>(
    queryKey,
    `/api/tenant/workflows/executions/${executionId}`,
  );
  const detail = data?.data;

  const undoMutation = useMutation({
    mutationFn: () => fetchJsonOrThrow<{ data: UndoSummary }>(
      `/api/tenant/workflows/executions/${executionId}`,
      { method: 'POST' },
    ),
    onSuccess: (res) => {
      const s = res.data;
      toast.success(`Undo: ${s.undone} reversed, ${s.skipped} skipped, ${s.irreversible} irreversible`);
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ['tenant', 'automation', 'runs'] });
      onChanged?.();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading && !detail) {
    return <p className="p-4 text-sm text-muted-foreground">Loading run…</p>;
  }
  const failed = Boolean(error) && !detail;
  const reason = error?.message || 'no response from the server';
  if (failed || !detail) {
    return <div className="p-4"><InlineErrorState message={`Failed to load this run: ${reason}`} onRetry={() => { void refetch(); }} /></div>;
  }

  const { execution, actions, logs } = detail;
  const reversible = actions.filter((a) => a.undo.kind === 'reversible').length;
  const irreversible = actions.filter((a) => a.undo.kind === 'irreversible').length;
  const canUndo = reversible > 0 && execution.status !== 'running';

  const confirmUndo = () => {
    void confirmThen(
      `Undo ${reversible} reversible action(s) from this run?` +
        (irreversible > 0 ? ` ${irreversible} action(s) (sent messages, webhooks) cannot be undone.` : ''),
      async () => { await undoMutation.mutateAsync(); },
      'always',
      'Undo',
    );
  };

  return (
    <div className="p-4 space-y-4 bg-muted/10">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1">
          <p className="text-sm font-semibold flex items-center gap-2">
            {statusIcon(execution.status)}
            Run {execution.id.slice(0, 8)} · {execution.status}
            {execution.workflowName ? <span className="text-muted-foreground font-normal">· {execution.workflowName}</span> : null}
          </p>
          <p className="text-xs text-muted-foreground">
            Started {formatDateTimeShort(execution.startedAt)}
            {execution.completedAt ? ` · finished ${formatDateTimeShort(execution.completedAt)}` : ''}
            {execution.contactId ? ` · contact ${execution.contactId.slice(0, 8)}` : ''}
          </p>
          {execution.errorMessage && (
            <p className="text-xs text-red-600 dark:text-red-400" role="alert">{execution.errorMessage}</p>
          )}
        </div>
        <button
          type="button"
          onClick={confirmUndo}
          disabled={!canUndo || undoMutation.isPending}
          title={canUndo ? 'Reverse the reversible actions of this run' : reversible === 0 ? 'Nothing in this run can be undone' : 'This run is still running'}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Undo2 className="w-3.5 h-3.5" />
          {undoMutation.isPending ? 'Undoing…' : `Undo (${reversible})`}
        </button>
      </div>

      {error && (
        <InlineErrorState message={`Could not refresh, so this is the last read: ${reason}`} onRetry={() => { void refetch(); }} />
      )}

      <div className="border rounded-lg overflow-x-auto bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted/40">
            <tr>
              <th className="text-left px-3 py-2 font-semibold">Action</th>
              <th className="text-left px-3 py-2 font-semibold">Status</th>
              <th className="text-left px-3 py-2 font-semibold">Undo</th>
              <th className="text-left px-3 py-2 font-semibold">Error</th>
            </tr>
          </thead>
          <tbody>
            {actions.length === 0 ? (
              <tr><td colSpan={4} className="px-3 py-4 text-muted-foreground">No actions were executed in this run.</td></tr>
            ) : actions.map((action) => {
              const label = undoLabel(action);
              return (
                <tr key={action.id} className="border-t border-border/60 align-top">
                  <td className="px-3 py-2 font-medium">{action.actionType}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1 text-xs">{statusIcon(action.status)}{action.status}</span>
                  </td>
                  <td className={`px-3 py-2 text-xs ${label.className}`}>{label.text}</td>
                  <td className="px-3 py-2 text-xs text-red-600 dark:text-red-400 max-w-[280px] truncate" title={action.errorMessage ?? undefined}>
                    {action.errorMessage ?? ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {execution.undo && typeof execution.undo['at'] === 'string' && (
        <p className="text-xs text-muted-foreground">
          Undo ran {formatDateTimeShort(execution.undo['at'] as string)}: {String(execution.undo['undone'] ?? 0)} reversed,{' '}
          {String(execution.undo['skipped'] ?? 0)} skipped, {String(execution.undo['irreversible'] ?? 0)} irreversible.
        </p>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRight className="w-3.5 h-3.5" /> Execution log ({logs.length})
        </summary>
        <ul className="mt-2 space-y-1 font-mono text-xs">
          {logs.map((log) => (
            <li key={log.id} className={log.level === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}>
              <span className="text-muted-foreground/70">{formatDateTimeShort(log.createdAt)}</span>{' '}
              {log.stepName ? <span className="text-foreground">[{log.stepName}]</span> : null} {log.message}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
