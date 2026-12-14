/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * First-run "Getting started" card (#4711).
 *
 * A non-blocking checklist on the dashboard: every row links to the feature
 * page that already does the work (no duplicate flows), can be skipped, and
 * the whole card can be dismissed. Progress and dismissals persist through
 * the existing /api/tenant/onboarding API in onboarding_progress.
 *
 * A refused read renders as a failure panel, never as an empty checklist:
 * "nothing done yet" and "we could not ask" must not look the same.
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, Circle, X } from 'lucide-react';
import { fetchJsonSafe } from '@/lib/fetch-json';
import { cn } from '@/lib/utils';
import InlineErrorState from '@/components/shared/inline-error-state';
import type { GettingStartedState } from '@/lib/onboarding/getting-started';

interface OnboardingResponse {
  completed?: boolean;
  getting_started?: GettingStartedState;
}

export default function GettingStartedCard() {
  const [state, setState] = useState<GettingStartedState | null>(null);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const res = await fetchJsonSafe<OnboardingResponse>('/api/tenant/onboarding', { credentials: 'include', signal });
    if (res.status === 'ok') {
      setState(res.data.getting_started ?? null);
      setCompleted(Boolean(res.data.completed));
      setError(null);
    } else if (res.status === 'error') {
      setState(null);
      setError(res.message);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const record = useCallback(async (step: string) => {
    setBusy(step);
    const res = await fetchJsonSafe('/api/tenant/onboarding', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step }),
      credentials: 'include',
    });
    if (res.status === 'ok') {
      await load();
    } else if (res.status === 'error') {
      setError(res.message);
    }
    setBusy(null);
  }, [load]);

  if (error) {
    return (
      <InlineErrorState
        message={`Could not load your getting-started checklist. (${error})`}
        onRetry={() => { setError(null); void load(); }}
      />
    );
  }

  if (!state || completed || state.dismissed || state.allDone) return null;

  const pct = state.total > 0 ? Math.round((state.doneCount / state.total) * 100) : 0;

  return (
    <section aria-labelledby="getting-started-title" className="admin-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="getting-started-title" className="font-bold">Getting started</h2>
          <p className="text-xs text-muted-foreground mt-0.5">{state.doneCount} of {state.total} done</p>
        </div>
        <button
          type="button"
          aria-label="Dismiss getting started"
          disabled={busy !== null}
          onClick={() => void record('getting_started_dismissed')}
          className="p-2 -m-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors min-h-11 min-w-11 flex items-center justify-center disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div
        className="mt-3 h-1.5 rounded-full bg-muted overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={state.total}
        aria-valuenow={state.doneCount}
        aria-label="Getting started progress"
      >
        <div className="h-full rounded-full bg-violet-600 transition-all" style={{ width: `${pct}%` }} />
      </div>

      <ul className="mt-4 space-y-2">
        {state.steps.map((step) => {
          const finished = step.done || step.skipped;
          return (
            <li key={step.key} className="flex items-center gap-3 p-3 rounded-xl border border-border/70">
              {step.done
                ? <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                : <Circle className={cn('w-4 h-4 shrink-0', step.skipped ? 'text-muted-foreground/40' : 'text-muted-foreground')} />}
              <div className="min-w-0 flex-1">
                <p className={cn('text-sm font-medium truncate', finished && 'text-muted-foreground')}>{step.title}</p>
                <p className="text-xs text-muted-foreground truncate">{step.description}</p>
              </div>
              {step.skipped && !step.done ? (
                <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/60">Skipped</span>
              ) : !step.done ? (
                <div className="flex items-center gap-1 shrink-0">
                  <Link
                    href={step.href}
                    className="inline-flex items-center gap-1 px-3 min-h-11 rounded-lg text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/30 transition-colors"
                  >
                    {step.cta}<ArrowRight className="w-3 h-3" />
                  </Link>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void record(`getting_started_skipped:${step.key}`)}
                    className="px-2 min-h-11 text-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  >
                    Skip
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
