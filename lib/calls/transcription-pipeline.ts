/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Call transcription + conversation intelligence pipeline (#4765).
 *
 * The schema already carried the destination columns and nothing wrote them:
 *   - `call_recordings.transcription`        ← the transcript
 *   - `conversation_metrics.sentiment_score`  ← the analysed sentiment
 *   - `call_notes.summary/action_items/...`   ← summary + next steps
 *   - `call_logs.metadata.conversation_intelligence` ← what the call surfaces read
 *
 * This module is the writer. It resolves the call under the same tenant +
 * owner scope as the sibling call routes, transcribes the recording, runs the
 * existing AI gateway (deterministic fallback included), and persists the
 * result idempotently: running it twice updates instead of duplicating.
 *
 * A transcription failure is recorded on the call (status + code + retryable)
 * and logged; the call log itself is never deleted or blocked by it, and the
 * endpoint can simply be called again.
 */
import { db } from '@/drizzle/db';
import { callLogs, callRecordings, conversationMetrics, callNotes } from '@/drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { transcribeRecording, type SttErrorCode } from '@/lib/ai/speech-to-text';
import { analyzeConversation, type ConversationIntelligence, type SentimentLabel } from '@/lib/ai/conversation-intelligence';
import { logError } from '@/lib/errors-server';

export interface CallIntelligenceMetadata {
  status: 'completed' | 'failed';
  summary?: string;
  sentiment?: SentimentLabel;
  sentiment_score?: number;
  next_steps?: string[];
  source?: 'ai' | 'fallback';
  provider?: string | null;
  model?: string | null;
  transcript_chars?: number;
  /** Stored on the call only when it has no contact to attach a recording row to. */
  transcript?: string;
  completed_at?: string;
  code?: string;
  message?: string;
  retryable?: boolean;
  failed_at?: string;
}

export interface TranscribeCallSuccess {
  ok: true;
  callId: string;
  contactId: string | null;
  transcript: string;
  intelligence: ConversationIntelligence;
  stt: { model: string; latencyMs: number };
}

export type PipelineErrorCode = 'not_found' | 'no_recording' | 'transcription_failed';

export interface TranscribeCallFailure {
  ok: false;
  callId: string;
  error: {
    code: PipelineErrorCode;
    message: string;
    retryable: boolean;
    providerCode?: SttErrorCode;
  };
}

export type TranscribeCallResult = TranscribeCallSuccess | TranscribeCallFailure;

export interface TranscribeCallInput {
  tenantId: string;
  userId: string;
  callId: string;
  /** Mirrors `contacts.view_all`: without it a caller may only act on their own logs. */
  canViewAll: boolean;
}

/** Read `conversation_intelligence` out of a call_logs.metadata JSONB value. */
export function readCallIntelligence(metadata: unknown): CallIntelligenceMetadata | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = (metadata as Record<string, unknown>)['conversation_intelligence'];
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record['status'] !== 'completed' && record['status'] !== 'failed') return null;
  return record as unknown as CallIntelligenceMetadata;
}

function callOwnerFilter(input: Pick<TranscribeCallInput, 'userId' | 'canViewAll'>) {
  return input.canViewAll ? undefined : eq(callLogs.userId, input.userId);
}

/** Merge one `conversation_intelligence` object into the call's metadata. */
async function mergeCallMetadata(
  input: Pick<TranscribeCallInput, 'tenantId' | 'userId' | 'canViewAll' | 'callId'>,
  intelligence: CallIntelligenceMetadata,
): Promise<void> {
  const patch = JSON.stringify({ conversation_intelligence: intelligence });
  await db
    .update(callLogs)
    .set({
      metadata: sql`COALESCE(${callLogs.metadata}, '{}'::jsonb) || ${patch}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(callLogs.id, input.callId),
      eq(callLogs.tenantId, input.tenantId),
      isNull(callLogs.deletedAt),
      callOwnerFilter(input),
    ));
}

async function persistRecording(row: {
  tenantId: string;
  contactId: string;
  recordingUrl: string;
  transcript: string;
  durationSeconds: number | null;
  direction: string | null;
}): Promise<void> {
  const [existing] = await db
    .select({ id: callRecordings.id })
    .from(callRecordings)
    .where(and(
      eq(callRecordings.tenantId, row.tenantId),
      eq(callRecordings.contactId, row.contactId),
      eq(callRecordings.recordingUrl, row.recordingUrl),
      isNull(callRecordings.deletedAt),
    ))
    .limit(1);

  if (existing) {
    await db
      .update(callRecordings)
      .set({
        transcription: row.transcript,
        durationSeconds: row.durationSeconds,
        updatedAt: new Date(),
      })
      .where(and(
        eq(callRecordings.id, existing.id),
        eq(callRecordings.tenantId, row.tenantId),
      ));
    return;
  }

  await db.insert(callRecordings).values({
    tenantId: row.tenantId,
    contactId: row.contactId,
    recordingUrl: row.recordingUrl,
    transcription: row.transcript,
    durationSeconds: row.durationSeconds,
    direction: row.direction,
  });
}

async function persistCallNote(row: {
  tenantId: string;
  contactId: string;
  callId: string;
  userId: string;
  durationSeconds: number | null;
  intelligence: ConversationIntelligence;
}): Promise<void> {
  const values = {
    summary: row.intelligence.summary,
    sentiment: row.intelligence.sentiment.label,
    actionItems: row.intelligence.nextSteps,
    durationSeconds: row.durationSeconds,
    updatedAt: new Date(),
  };

  const [existing] = await db
    .select({ id: callNotes.id })
    .from(callNotes)
    .where(and(
      eq(callNotes.tenantId, row.tenantId),
      eq(callNotes.callId, row.callId),
      eq(callNotes.contactId, row.contactId),
      isNull(callNotes.deletedAt),
    ))
    .limit(1);

  if (existing) {
    await db
      .update(callNotes)
      .set(values)
      .where(and(eq(callNotes.id, existing.id), eq(callNotes.tenantId, row.tenantId)));
    return;
  }

  await db.insert(callNotes).values({
    tenantId: row.tenantId,
    contactId: row.contactId,
    callId: row.callId,
    userId: row.userId,
    ...values,
  });
}

/** Recompute the per-contact rollup and store the latest sentiment on it. */
async function persistConversationMetrics(row: {
  tenantId: string;
  contactId: string;
  sentimentScore: number;
}): Promise<void> {
  const [aggregate] = await db
    .select({
      totalCalls: sql<number>`count(*)::int`,
      totalSeconds: sql<number>`COALESCE(SUM(${callLogs.duration}), 0)::int`,
      lastCallAt: sql<Date | null>`MAX(${callLogs.createdAt})`,
    })
    .from(callLogs)
    .where(and(
      eq(callLogs.tenantId, row.tenantId),
      eq(callLogs.contactId, row.contactId),
      isNull(callLogs.deletedAt),
    ));

  const totalCalls = aggregate?.totalCalls ?? 0;
  const totalSeconds = aggregate?.totalSeconds ?? 0;
  const avgSeconds = totalCalls > 0 ? (totalSeconds / totalCalls).toFixed(2) : '0';
  const lastCallAt = aggregate?.lastCallAt ? new Date(aggregate.lastCallAt) : null;

  const [existing] = await db
    .select({ id: conversationMetrics.id })
    .from(conversationMetrics)
    .where(and(
      eq(conversationMetrics.tenantId, row.tenantId),
      eq(conversationMetrics.contactId, row.contactId),
      isNull(conversationMetrics.deletedAt),
    ))
    .limit(1);

  const values = {
    totalCalls,
    totalDurationSeconds: totalSeconds,
    avgDurationSeconds: avgSeconds,
    lastCallAt,
    sentimentScore: row.sentimentScore.toFixed(4),
    updatedAt: new Date(),
  };

  if (existing) {
    await db
      .update(conversationMetrics)
      .set(values)
      .where(and(eq(conversationMetrics.id, existing.id), eq(conversationMetrics.tenantId, row.tenantId)));
    return;
  }

  await db.insert(conversationMetrics).values({
    tenantId: row.tenantId,
    contactId: row.contactId,
    ...values,
  });
}

/**
 * Transcribe one call, analyze it and persist everything.
 * Resolves to a typed result; only unexpected persistence errors throw.
 */
export async function transcribeCall(input: TranscribeCallInput): Promise<TranscribeCallResult> {
  const [call] = await db
    .select({
      id: callLogs.id,
      contactId: callLogs.contactId,
      recordedUrl: callLogs.recordedUrl,
      duration: callLogs.duration,
      direction: callLogs.direction,
      userId: callLogs.userId,
      metadata: callLogs.metadata,
    })
    .from(callLogs)
    .where(and(
      eq(callLogs.id, input.callId),
      eq(callLogs.tenantId, input.tenantId),
      isNull(callLogs.deletedAt),
      callOwnerFilter(input),
    ))
    .limit(1);

  if (!call) {
    return {
      ok: false,
      callId: input.callId,
      error: { code: 'not_found', message: 'Call log not found', retryable: false },
    };
  }

  if (!call.recordedUrl) {
    return {
      ok: false,
      callId: call.id,
      error: { code: 'no_recording', message: 'This call has no recording URL to transcribe', retryable: false },
    };
  }

  const stt = await transcribeRecording({
    tenantId: input.tenantId,
    userId: input.userId,
    recordingUrl: call.recordedUrl,
  });

  if (!stt.ok) {
    await logError({
      error: new Error(stt.message),
      context: 'call transcription',
      tenantId: input.tenantId,
      userId: input.userId,
      metadata: { call_id: call.id, provider_code: stt.code, retryable: stt.retryable },
    });
    // Record the failure so the call surface can show it and offer a retry.
    // This write must never mask the transcription error being reported.
    try {
      await mergeCallMetadata(input, {
        status: 'failed',
        code: stt.code,
        message: stt.message,
        retryable: stt.retryable,
        failed_at: new Date().toISOString(),
      });
    } catch (persistErr) {
      await logError({ error: persistErr, context: 'call transcription failure metadata', tenantId: input.tenantId, userId: input.userId });
    }
    return {
      ok: false,
      callId: call.id,
      error: {
        code: 'transcription_failed',
        message: stt.message,
        retryable: stt.retryable,
        providerCode: stt.code,
      },
    };
  }

  const intelligence = await analyzeConversation({
    tenantId: input.tenantId,
    userId: input.userId,
    transcript: stt.text,
    callId: call.id,
  });

  if (call.contactId) {
    await persistRecording({
      tenantId: input.tenantId,
      contactId: call.contactId,
      recordingUrl: call.recordedUrl,
      transcript: stt.text,
      durationSeconds: call.duration ?? null,
      direction: call.direction ?? null,
    });
    await persistCallNote({
      tenantId: input.tenantId,
      contactId: call.contactId,
      callId: call.id,
      userId: input.userId,
      durationSeconds: call.duration ?? null,
      intelligence,
    });
    await persistConversationMetrics({
      tenantId: input.tenantId,
      contactId: call.contactId,
      sentimentScore: intelligence.sentiment.score,
    });
  }

  await mergeCallMetadata(input, {
    status: 'completed',
    summary: intelligence.summary,
    sentiment: intelligence.sentiment.label,
    sentiment_score: intelligence.sentiment.score,
    next_steps: intelligence.nextSteps,
    source: intelligence.source,
    provider: intelligence.provider ?? null,
    model: intelligence.model ?? null,
    transcript_chars: stt.text.length,
    completed_at: new Date().toISOString(),
    // Only calls without a contact skip call_recordings; keep the transcript
    // reachable on the call itself in that case.
    ...(call.contactId ? {} : { transcript: stt.text }),
  });

  return {
    ok: true,
    callId: call.id,
    contactId: call.contactId,
    transcript: stt.text,
    intelligence,
    stt: { model: stt.model, latencyMs: stt.latencyMs },
  };
}

/**
 * Stored transcript + intelligence for one call, tenant/owner scoped.
 * Used by the GET side of the transcribe route so the call surfaces can show
 * what a previous run persisted without re-billing the provider.
 */
export async function getCallTranscription(input: {
  tenantId: string;
  userId: string;
  callId: string;
  canViewAll: boolean;
}): Promise<{
  callId: string;
  transcript: string | null;
  intelligence: CallIntelligenceMetadata | null;
} | null> {
  const [call] = await db
    .select({
      id: callLogs.id,
      contactId: callLogs.contactId,
      recordedUrl: callLogs.recordedUrl,
      metadata: callLogs.metadata,
    })
    .from(callLogs)
    .where(and(
      eq(callLogs.id, input.callId),
      eq(callLogs.tenantId, input.tenantId),
      isNull(callLogs.deletedAt),
      callOwnerFilter(input),
    ))
    .limit(1);

  if (!call) return null;

  let transcript: string | null = null;
  if (call.contactId && call.recordedUrl) {
    const [recording] = await db
      .select({ transcription: callRecordings.transcription })
      .from(callRecordings)
      .where(and(
        eq(callRecordings.tenantId, input.tenantId),
        eq(callRecordings.contactId, call.contactId),
        eq(callRecordings.recordingUrl, call.recordedUrl),
        isNull(callRecordings.deletedAt),
      ))
      .limit(1);
    transcript = recording?.transcription ?? null;
  }

  return {
    callId: call.id,
    transcript,
    intelligence: readCallIntelligence(call.metadata),
  };
}
