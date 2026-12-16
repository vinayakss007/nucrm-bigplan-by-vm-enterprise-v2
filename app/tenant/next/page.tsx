/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * Next Actions page (#4708): one owner-scoped surface listing what needs the
 * user now, grouped by kind, with a named failure for any source that could
 * not be read (never rendered as "nothing to do").
 */

import Link from 'next/link';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { useApiQuery } from '@/lib/query/client';
import InlineErrorState from '@/components/shared/inline-error-state';
import { EmptyState } from '@/components/shared/empty-state';
import {
  NEXT_ACTION_KINDS,
  NEXT_ACTION_KIND_LABELS,
  type NextActionsResult,
} from '@/lib/next-actions/model';

const PRIORITY_STYLES: Record<string, string> = {
  high: 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300',
  medium: 'bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-300',
  low: 'bg-muted text-muted-foreground',
};

export default function NextActionsPage() {
  const { data, isLoading, error, refetch } = useApiQuery<{ data: NextActionsResult }>(
    ['tenant', 'next-actions'],
    '/api/tenant/next-actions',
    { placeholderData: (prev) => prev },
  );

  const result = data?.data;

  if (isLoading && !result) {
    return (
      <div className="p-6 space-y-3 animate-pulse">
        <div className="h-8 w-48 rounded bg-muted" />
        {[1, 2, 3].map((i) => <div key={i} className="h-16 rounded-xl bg-muted" />)}
      </div>
    );
  }

  if (error && !result) {
    return (
      <div className="p-6">
        <InlineErrorState
          message={`Failed to load next actions: ${error.message || 'no response from the server'}`}
          onRetry={refetch}
        />
      </div>
    );
  }

  const actions = result?.actions ?? [];
  const failed = result?.failed ?? [];

  return (
    <div className="p-6 space-y-6 max-w-4xl">
      <header>
        <h1 className="text-2xl font-bold">Next actions</h1>
        <p className="text-sm text-muted-foreground">Everything waiting on you, across the workspace.</p>
      </header>

      {failed.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/20 p-4">
          <p className="text-sm font-semibold flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4" /> Some sources could not be read
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-800/80 dark:text-amber-300/80">
            {failed.map((f) => (
              <li key={f.kind}>{NEXT_ACTION_KIND_LABELS[f.kind]}: {f.message}</li>
            ))}
          </ul>
        </div>
      )}

      {actions.length === 0 ? (
        <EmptyState
          type="generic"
          title="You're all caught up"
          description="No follow-up, task, reply, approval or SLA breach is waiting on you right now."
        />
      ) : (
        NEXT_ACTION_KINDS.map((kind) => {
          const rows = actions.filter((a) => a.kind === kind);
          if (rows.length === 0) return null;
          return (
            <section key={kind} aria-labelledby={`kind-${kind}`} className="space-y-2">
              <h2 id={`kind-${kind}`} className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground">
                {NEXT_ACTION_KIND_LABELS[kind]} <span className="text-foreground/50">({rows.length})</span>
              </h2>
              <ul className="space-y-1.5">
                {rows.map((action) => (
                  <li key={`${action.kind}-${action.id}`}>
                    <Link
                      href={action.href}
                      className="flex items-center gap-3 p-3 rounded-xl border border-border/70 hover:bg-accent/30 transition-colors group"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium truncate">{action.title}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {[action.subtitle, action.dueAt ? new Date(action.dueAt).toLocaleString() : null].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${PRIORITY_STYLES[action.priority] ?? PRIORITY_STYLES.low}`}>
                        {action.priority}
                      </span>
                      <ArrowRight className="w-4 h-4 text-muted-foreground/40 group-hover:text-foreground transition-colors shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
