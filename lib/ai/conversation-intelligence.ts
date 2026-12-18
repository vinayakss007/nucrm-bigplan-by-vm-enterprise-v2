/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Conversation intelligence over a call transcript (#4765).
 *
 * One AI-gateway call asks for summary, sentiment and next steps as strict
 * JSON. The gateway already handles provider fallback, PII redaction, credits
 * and `ai_activity` logging. When AI is unavailable (no provider, no key,
 * provider outage, unparseable answer) this module returns the deterministic
 * fallback instead of throwing: the product must work fully with AI disabled.
 */
import { z } from 'zod';
import { chat } from './gateway';
import { logError } from '@/lib/errors-server';

export type SentimentLabel = 'positive' | 'neutral' | 'negative';

export interface ConversationIntelligence {
  summary: string;
  sentiment: { score: number; label: SentimentLabel };
  nextSteps: string[];
  /** 'ai' when the gateway answered and its JSON validated; 'fallback' otherwise. */
  source: 'ai' | 'fallback';
  provider?: string;
  model?: string;
}

export interface AnalyzeConversationInput {
  tenantId: string;
  userId: string | null;
  transcript: string;
  callId: string;
}

const AI_SCHEMA = z.object({
  summary: z.string().trim().min(1).max(1000),
  sentiment: z.enum(['positive', 'neutral', 'negative']),
  sentiment_score: z.number().min(-1).max(1),
  next_steps: z.array(z.string().trim().min(1).max(300)).max(5).default([]),
});

const POSITIVE_CUES = [
  'thank', 'thanks', 'great', 'good', 'happy', 'interested', 'love', 'excellent',
  'perfect', 'yes', 'appreciate', 'helpful', 'sounds good', 'excited',
];

const NEGATIVE_CUES = [
  'bad', 'terrible', 'angry', 'frustrated', 'hate', 'worst', 'poor', 'horrible',
  'no', 'not', 'cancel', 'refund', 'complaint', 'unhappy', 'disappointed', 'issue',
];

const ACTION_CUES = [
  'will ', 'need to', 'needs to', 'follow up', 'follow-up', 'send ', 'schedule',
  'next step', 'can you', 'could you', 'please ', 'let me', 'i\'ll ', 'we\'ll ',
  'action item', 'todo', 'to-do', 'circle back', 'reach out',
];

function countCue(text: string, cues: string[]): number {
  let hits = 0;
  for (const cue of cues) {
    if (/[\s-]/.test(cue.trim()) || cue !== cue.trim()) {
      // Multi-word or intentionally padded cue: count plain occurrences.
      let from = 0;
      for (;;) {
        const at = text.indexOf(cue, from);
        if (at === -1) break;
        hits++;
        from = at + cue.length;
      }
      continue;
    }
    // Single word: require word boundaries so "no" never matches "onboarding".
    const escaped = cue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    hits += text.match(new RegExp(`\\b${escaped}\\b`, 'g'))?.length ?? 0;
  }
  return hits;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Rule-based intelligence: no provider, no key, always answers. */
export function deterministicIntelligence(transcript: string): ConversationIntelligence {
  const text = transcript.replace(/\s+/g, ' ').trim();
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const summary =
    (sentences.slice(0, 2).join(' ') || text).slice(0, 280) ||
    'No transcript content to summarize.';

  const positive = countCue(text.toLowerCase(), POSITIVE_CUES);
  const negative = countCue(text.toLowerCase(), NEGATIVE_CUES);
  const score = positive + negative === 0
    ? 0
    : Number(clamp((positive - negative) / Math.max(1, positive + negative), -1, 1).toFixed(4));
  const label: SentimentLabel = score > 0.15 ? 'positive' : score < -0.15 ? 'negative' : 'neutral';

  const nextSteps = sentences
    .filter((s) => ACTION_CUES.some((cue) => s.toLowerCase().includes(cue)))
    .slice(0, 3)
    .map((s) => s.slice(0, 200));

  return { summary, sentiment: { score, label }, nextSteps, source: 'fallback' };
}

function parseAiAnswer(raw: string): z.infer<typeof AI_SCHEMA> | null {
  let cleaned = raw.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  const result = AI_SCHEMA.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * Summarize, score and extract next steps from a transcript.
 * Never throws: gateway failures fall back to the deterministic result.
 */
export async function analyzeConversation(input: AnalyzeConversationInput): Promise<ConversationIntelligence> {
  const fallback = deterministicIntelligence(input.transcript);

  const systemPrompt = `You analyze a CRM call transcript. Return ONLY valid JSON:
{
  "summary": "<2-3 sentence summary of the call>",
  "sentiment": "positive" | "neutral" | "negative",
  "sentiment_score": <number from -1 (very negative) to 1 (very positive)>,
  "next_steps": ["<concrete action item>", ...]
}
Rules: quote nothing verbatim beyond what the summary needs; next_steps is at most 3 items and may be empty.`;

  try {
    const resp = await chat({
      tenantId: input.tenantId,
      userId: input.userId,
      action: 'summarize',
      system: systemPrompt,
      messages: [{ role: 'user', content: input.transcript.slice(0, 12_000) }],
      max_tokens: 500,
      temperature: 0.2,
      entityType: 'call',
      entityId: input.callId,
      metadata: { feature: 'call_transcription' },
    });

    const parsed = parseAiAnswer(resp.text);
    if (!parsed) return fallback;

    return {
      summary: parsed.summary,
      sentiment: { score: parsed.sentiment_score, label: parsed.sentiment },
      nextSteps: parsed.next_steps,
      source: 'ai',
      provider: resp.provider,
      model: resp.model,
    };
  } catch (err) {
    await logError({
      error: err,
      context: 'ai conversation-intelligence',
      tenantId: input.tenantId,
      userId: input.userId ?? undefined,
      metadata: { call_id: input.callId },
    });
    return fallback;
  }
}
