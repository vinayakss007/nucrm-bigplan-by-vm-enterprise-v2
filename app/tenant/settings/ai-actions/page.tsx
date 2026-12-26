/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4738 — AI action policy settings (change / recommend / never).
 *
 * `change` lets the AI write directly, `recommend` turns each AI write into an
 * approval in /tenant/approvals, `never` refuses it. Per action kind with a
 * workspace default. Stored in tenants.settings.ai_action_policy.
 */
'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import Link from 'next/link';
import { Bot, CheckCircle2, Loader2, ShieldCheck, ShieldX } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  AI_ACTION_KINDS, AI_ACTION_LABELS, AI_WRITE_MODES, AI_WRITE_MODE_DESCRIPTIONS,
  AI_WRITE_MODE_LABELS, parseAiActionPolicy, resolveAiActionMode,
  type AiActionKind, type AiActionPolicy, type AiWriteMode,
} from '@/lib/ai/action-kinds';

type Resp = { data: AiActionPolicy };
const SETTINGS_QUERY = ['tenant', 'ai', 'action-policy'] as const;

const MODE_TONES: Record<AiWriteMode, string> = {
  change: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-300',
  recommend: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300',
  never: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800/60 dark:bg-red-950/30 dark:text-red-300',
};

export default function AiActionPolicyPage() {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<AiActionPolicy | null>(null);
  const [saved, setSaved] = useState(false);
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(['tenant', 'me'], '/api/tenant/me');
  const isAdmin = meData?.is_admin ?? false;

  const { data, isLoading: loading, error: loadError, refetch } = useApiQuery<Resp>(
    SETTINGS_QUERY,
    '/api/tenant/ai/action-policy',
    { retry: false },
  );

  // #2872 shape: a read that never answered is an outage; a refused refresh
  // over data we already have is staleness, and the two never share a banner.
  const failed = Boolean(loadError) && !data;
  const stale = Boolean(loadError) && Boolean(data);
  const reason = loadError?.message || 'no response from the server';

  const stored = parseAiActionPolicy(data?.data);
  const policy = draft ?? stored;

  const saveMutation = useMutation({
    mutationFn: async (next: AiActionPolicy) => {
      const resp = await fetchJsonOrThrow<Resp>('/api/tenant/ai/action-policy', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      return resp;
    },
    onMutate: () => setSaved(false),
    onSuccess: (resp) => {
      queryClient.setQueryData(SETTINGS_QUERY, resp);
      setDraft(null);
      setSaved(true);
    },
  });
  const saving = saveMutation.isPending;
  const writeReason = saveMutation.error?.message || 'no response from the server';

  function setDefault(mode: AiWriteMode) {
    setDraft({ ...policy, default: mode });
  }
  function setKind(kind: AiActionKind, mode: AiWriteMode | 'default') {
    const actions = { ...policy.actions };
    if (mode === 'default') delete actions[kind];
    else actions[kind] = mode;
    setDraft({ ...policy, actions });
  }

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return <div className="flex flex-col items-center justify-center py-24 gap-3 text-center"><ShieldX className="w-10 h-10 text-muted-foreground/40" /><p className="font-medium">Admin access required</p><p className="text-sm text-muted-foreground">Only administrators can manage AI action policies.</p></div>;

  return (
    <div className="space-y-6 animate-fade-in pb-12 max-w-3xl">
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shadow-lg shrink-0">
          <Bot className="w-6 h-6 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-bold">AI Actions &amp; Approvals</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Decide what the AI may change on its own, what needs a person&apos;s approval, and what it may never do.
          </p>
        </div>
      </div>

      {saveMutation.error && (
        <InlineErrorState message={`Failed to save the AI action policy: ${writeReason}`} />
      )}

      {saved && (
        <div className="rounded-xl border border-green-300 bg-green-50 dark:border-green-800/50 dark:bg-green-950/20 px-4 py-3 text-sm text-green-700 dark:text-green-300 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="flex-1">AI action policy saved.</span>
        </div>
      )}

      {stale && (
        <InlineErrorState
          message={`Could not refresh the AI action policy, so what is below is the last read: ${reason}. A change someone else made since the fetch is not shown, and saving now writes over settings this page has not seen.`}
          onRetry={refetch}
        />
      )}

      {loading && !data ? (
        <div className="rounded-xl border border-border bg-card p-6 sm:p-12 text-center text-muted-foreground">
          <Loader2 className="w-5 h-5 mx-auto mb-2 animate-spin" />Loading…
        </div>
      ) : failed ? (
        <InlineErrorState
          message={`Failed to load the AI action policy: ${reason}`}
          onRetry={refetch}
        />
      ) : (
        <>
          <section className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-violet-600" /> Default for every AI action
              </h2>
              <p className="text-xs text-muted-foreground mt-1">
                Action kinds without their own setting use this.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {AI_WRITE_MODES.map((mode) => {
                const active = policy.default === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setDefault(mode)}
                    aria-pressed={active}
                    className={cn(
                      'text-left rounded-lg border p-3 transition-colors',
                      active ? MODE_TONES[mode] : 'border-border bg-background hover:bg-accent',
                    )}
                  >
                    <p className="text-sm font-semibold">{AI_WRITE_MODE_LABELS[mode]}</p>
                    <p className="text-[11px] mt-0.5 opacity-80">{AI_WRITE_MODE_DESCRIPTIONS[mode]}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-xl border border-border bg-card p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold">Per-action overrides</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Leave a row on <span className="font-medium">Default</span> to follow the workspace default above.
              </p>
            </div>
            <div className="divide-y divide-border">
              {AI_ACTION_KINDS.map((kind) => {
                const override = policy.actions[kind];
                const effective = resolveAiActionMode(policy, kind);
                return (
                  <div key={kind} className="flex flex-col sm:flex-row sm:items-center gap-2 py-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium">{AI_ACTION_LABELS[kind]}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Effective: <span className={cn('font-semibold', effective === 'never' ? 'text-red-600' : effective === 'recommend' ? 'text-amber-600' : 'text-emerald-600')}>
                          {AI_WRITE_MODE_LABELS[effective]}
                        </span>
                      </p>
                    </div>
                    <select
                      aria-label={`Policy for ${AI_ACTION_LABELS[kind]}`}
                      value={override ?? 'default'}
                      onChange={(e) => setKind(kind, e.target.value as AiWriteMode | 'default')}
                      className="rounded-lg bg-background border border-border px-3 py-2 text-sm min-w-[160px] focus:outline-none focus:ring-1 focus:ring-violet-500"
                    >
                      <option value="default">Default</option>
                      {AI_WRITE_MODES.map((mode) => (
                        <option key={mode} value={mode}>{AI_WRITE_MODE_LABELS[mode]}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => saveMutation.mutate(policy)}
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-semibold"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {saving ? 'Saving…' : 'Save policy'}
            </button>
            {draft && (
              <button
                type="button"
                onClick={() => setDraft(null)}
                disabled={saving}
                className="px-4 py-2 rounded-lg border border-border hover:bg-accent text-sm"
              >
                Discard changes
              </button>
            )}
            <Link href="/tenant/approvals" className="text-sm text-violet-600 hover:underline">
              Open the approvals queue →
            </Link>
          </div>

          <p className="text-xs text-muted-foreground">
            Enforced on the server for every AI write. A <span className="font-medium">Recommend</span> proposal
            waits in <Link href="/tenant/approvals" className="underline">Approvals</Link> with the exact change,
            the record version and the model that proposed it; nothing is written until a person approves it.
          </p>
        </>
      )}
    </div>
  );
}
