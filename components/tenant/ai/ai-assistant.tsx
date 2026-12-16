/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Compass,
  Lightbulb,
  Loader2,
  Mail,
  MessageSquare,
  Target,
  TrendingUp,
  X,
  type LucideIcon,
} from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { cn } from '@/lib/utils';
import { formatAiResult } from './assistant-format';

type EntityType = 'contact' | 'deal';

/** The subset of a contact `POST /api/tenant/ai` scores and drafts from. */
export interface AssistantContact {
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  lead_status?: string | null;
  score?: number | null;
  notes?: string | null;
  tags?: string[] | null;
}

/** The subset of a deal `POST /api/tenant/ai` predicts from. */
export interface AssistantDeal {
  title?: string | null;
  stage?: string | null;
  value?: number | null;
  probability?: number | null;
  first_name?: string | null;
  last_name?: string | null;
  close_date?: string | null;
}

interface Props {
  entityType: EntityType;
  entityId: string;
  canEdit?: boolean;
  contact?: AssistantContact;
  deal?: AssistantDeal;
}

type Action = 'insights' | 'summary' | 'draft' | 'score' | 'predict' | 'followup';
type Result = { title: string; body: string };

const LABELS: Record<Action, string> = {
  insights: 'AI insights',
  summary: 'Summarize',
  draft: 'Draft email',
  score: 'Score lead',
  predict: 'Predict deal',
  followup: 'Next action',
};

const BUTTONS: { kind: Action; icon: LucideIcon; entities: EntityType[] }[] = [
  { kind: 'insights', icon: Lightbulb, entities: ['contact', 'deal'] },
  { kind: 'summary', icon: MessageSquare, entities: ['contact', 'deal'] },
  { kind: 'draft', icon: Mail, entities: ['contact', 'deal'] },
  { kind: 'score', icon: Target, entities: ['contact'] },
  { kind: 'predict', icon: TrendingUp, entities: ['deal'] },
  { kind: 'followup', icon: Compass, entities: ['contact', 'deal'] },
];

function jsonInit(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

/**
 * The record-level AI assistant: the panel the stub never rendered.
 *
 * It is the single entry point for the record AI actions, wired to endpoints
 * that already exist:
 *   - `/api/tenant/ai/{insights,summarize,email-draft}` for insights, summary, draft
 *   - `/api/tenant/ai` for score_lead / predict_deal / suggest_followup
 *
 * Every action reports its own error and keeps the last result on screen until
 * another action runs or the user closes it.
 */
export default function AIAssistant({ entityType, entityId, canEdit = false, contact, deal }: Props) {
  const [error, setError] = useState<string | null>(null);

  const action = useMutation({
    mutationFn: async (kind: Action): Promise<Result> => {
      if (kind === 'insights') {
        const data = await fetchJsonOrThrow<{ insights: { title: string; content: string }[] }>(
          '/api/tenant/ai/insights',
          jsonInit({ entity_type: entityType, entity_id: entityId }),
        );
        return {
          title: LABELS.insights,
          body: data.insights.length
            ? data.insights.map((i) => `• ${i.title}: ${i.content}`).join('\n')
            : 'No signals found for this record yet.',
        };
      }

      if (kind === 'summary') {
        const data = await fetchJsonOrThrow<{ summary: string }>(
          '/api/tenant/ai/summarize',
          jsonInit({ entity_type: entityType, entity_id: entityId }),
        );
        return { title: LABELS.summary, body: data.summary };
      }

      if (kind === 'draft') {
        const data = await fetchJsonOrThrow<{ subject: string; body: string }>(
          '/api/tenant/ai/email-draft',
          jsonInit({
            purpose: 'follow_up',
            ...(entityType === 'contact' ? { contact_id: entityId } : { deal_id: entityId }),
          }),
        );
        return { title: data.subject, body: data.body };
      }

      const apiAction = kind === 'score' ? 'score_lead' : kind === 'predict' ? 'predict_deal' : 'suggest_followup';
      const data = await fetchJsonOrThrow<{ result: unknown }>(
        '/api/tenant/ai',
        jsonInit({
          action: apiAction,
          ...(entityType === 'contact' ? { contact } : { deal }),
          context: entityType === 'contact' ? contact?.lead_status ?? undefined : deal?.stage ?? undefined,
        }),
      );
      return { title: LABELS[kind], body: formatAiResult(data.result) };
    },
    onMutate: () => setError(null),
    onError: (e: Error) => setError(e.message),
  });

  const result = action.data ?? null;
  const running = action.isPending;

  return (
    <div className="mb-4 rounded-xl border border-violet-200 bg-violet-50/40 dark:border-violet-900/50 dark:bg-violet-950/10 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-widest text-violet-700 dark:text-violet-300">AI assistant</span>
        {BUTTONS.filter((b) => b.entities.includes(entityType) && (b.kind !== 'draft' || canEdit)).map(({ kind, icon: Icon }) => (
          <button
            key={kind}
            type="button"
            onClick={() => action.mutate(kind)}
            disabled={running}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
              action.variables === kind
                ? 'border-violet-500 bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-200'
                : 'border-border bg-background hover:bg-muted',
            )}
          >
            {running && action.variables === kind ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
            {LABELS[kind]}
          </button>
        ))}
        {result && (
          <button type="button" onClick={() => action.reset()} aria-label="Close AI result" className="ml-auto text-muted-foreground hover:text-foreground">
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {error && <p className="text-xs text-red-600 dark:text-red-400 mt-2">{error}</p>}

      {result && (
        <div className="mt-3 rounded-lg border bg-card px-3 py-2">
          <p className="text-xs font-semibold">{result.title}</p>
          <p className="text-xs text-muted-foreground whitespace-pre-wrap mt-1">{result.body}</p>
          {(result.title === LABELS.draft || result.title === LABELS.summary) && (
            <p className="text-[10px] text-muted-foreground mt-2">Review before sending or acting on it.</p>
          )}
        </div>
      )}
    </div>
  );
}
