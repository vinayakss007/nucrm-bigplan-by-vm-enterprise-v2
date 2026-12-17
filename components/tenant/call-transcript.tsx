/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
/**
 * Transcript + conversation-intelligence panel for one call (#4765).
 *
 * Runs POST /api/tenant/calls/[id]/transcribe on demand and shows what was
 * persisted: summary, sentiment, next steps and the full transcript. When a
 * previous run already stored its analysis, the panel reads the stored copy
 * (GET) instead of paying the provider again.
 */
import { useState } from 'react';
import { Sparkles, ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

export interface CallIntelligence {
  status?: 'completed' | 'failed';
  summary?: string;
  sentiment?: string;
  sentiment_score?: number;
  next_steps?: string[];
  source?: 'ai' | 'fallback';
  code?: string;
  retryable?: boolean;
}

const SENTIMENT_STYLE: Record<string, string> = {
  positive: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  neutral: 'bg-muted text-muted-foreground',
  negative: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
};

/** Read `conversation_intelligence` out of a call row's metadata JSONB. */
export function readCallIntelligence(metadata: unknown): CallIntelligence | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = (metadata as Record<string, unknown>)['conversation_intelligence'];
  if (!value || typeof value !== 'object') return null;
  return value as CallIntelligence;
}

interface TranscriptionPayload {
  data: {
    transcript: string | null;
    intelligence: CallIntelligence | null;
  };
}

interface TranscribePayload {
  data: {
    transcript: string;
    intelligence: CallIntelligence;
  };
}

export function CallTranscriptPanel({
  callId,
  recordedUrl,
  metadata,
  className,
  onCompleted,
}: {
  callId: string;
  recordedUrl?: string | null;
  metadata?: unknown;
  className?: string;
  onCompleted?: () => void;
}) {
  const stored = readCallIntelligence(metadata);
  const [intelligence, setIntelligence] = useState<CallIntelligence | null>(stored);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasAnalysis = intelligence?.status === 'completed';

  async function run() {
    if (!recordedUrl) return;
    setBusy(true);
    setError(null);
    try {
      if (hasAnalysis || intelligence?.status === 'failed') {
        const { data } = await fetchJsonOrThrow<TranscriptionPayload>(`/api/tenant/calls/${callId}/transcribe`);
        setTranscript(data.transcript);
        setIntelligence(data.intelligence ?? intelligence);
      } else {
        const { data } = await fetchJsonOrThrow<TranscribePayload>(`/api/tenant/calls/${callId}/transcribe`, { method: 'POST' });
        setTranscript(data.transcript);
        setIntelligence(data.intelligence);
        onCompleted?.();
      }
      setOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transcription failed');
    } finally {
      setBusy(false);
    }
  }

  const failed = intelligence?.status === 'failed';
  const label = busy
    ? 'Transcribing…'
    : hasAnalysis
      ? 'Transcript & summary'
      : failed
        ? 'Retry transcription'
        : 'Transcribe call';

  return (
    <div className={cn('text-xs', className)}>
      <button
        type="button"
        onClick={() => { if (open) { setOpen(false); return; } void run(); }}
        disabled={busy || !recordedUrl}
        title={recordedUrl ? undefined : 'This call has no recording URL'}
        className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-[11px] font-medium hover:bg-accent disabled:opacity-50 transition-colors"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <Sparkles className="w-3 h-3 text-violet-500" />
        {label}
      </button>

      {error && <p role="alert" className="mt-1 text-[11px] text-red-600">{error}</p>}

      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-border bg-muted/20 p-2.5">
          {intelligence?.summary && <p className="text-muted-foreground">{intelligence.summary}</p>}
          {intelligence && (
            <div className="flex flex-wrap items-center gap-1.5">
              {intelligence.sentiment && (
                <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-medium capitalize', SENTIMENT_STYLE[intelligence.sentiment] ?? SENTIMENT_STYLE['neutral'])}>
                  {intelligence.sentiment}
                  {typeof intelligence.sentiment_score === 'number' ? ` ${intelligence.sentiment_score.toFixed(2)}` : ''}
                </span>
              )}
              {intelligence.source && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {intelligence.source === 'ai' ? 'AI analysis' : 'rule-based fallback'}
                </span>
              )}
            </div>
          )}
          {(intelligence?.next_steps?.length ?? 0) > 0 && (
            <div>
              <p className="font-medium">Next steps</p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {intelligence!.next_steps!.map((step, i) => <li key={i}>{step}</li>)}
              </ul>
            </div>
          )}
          {transcript && (
            <details>
              <summary className="cursor-pointer font-medium">Full transcript</summary>
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{transcript}</p>
            </details>
          )}
          {failed && !intelligence?.summary && (
            <p className="text-[11px] text-red-600">
              The last attempt failed{intelligence?.code ? ` (${intelligence.code})` : ''}
              {intelligence?.retryable ? ' — retrying may succeed.' : '.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
