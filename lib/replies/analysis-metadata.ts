/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import type { ReplyAnalysis } from '@/lib/lead-warming/reply-analyzer';

/**
 * The reply analysis of an inbound message, stored in that message's metadata
 * bag (`whatsapp_messages`, `email_messages`) so the conversation projection
 * can show it without a second table (#4691, #4621).
 */
export type ReplyInsight = {
  intent: string | null;
  sentiment: string | null;
  aiSummary: string | null;
  suggestedAction: string | null;
  analyzedBy: string | null;
};

/** The metadata keys written after `analyzeReply` answers. */
export function replyAnalysisMetadataPatch(analysis: ReplyAnalysis): Record<string, unknown> {
  return {
    intent: analysis.intent,
    sentiment: analysis.sentiment,
    intent_confidence: analysis.intentConfidence,
    sentiment_score: analysis.sentimentScore,
    ai_summary: analysis.summary,
    suggested_action: analysis.suggestedAction,
    analyzed_by: analysis.analyzedBy,
  };
}

/** Read the patch back out of the message's metadata (tolerates the raw provider body). */
export function readReplyInsight(metadata: unknown): ReplyInsight {
  const m = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
  const text = (key: string) => (typeof m[key] === 'string' ? (m[key] as string) : null);
  return {
    intent: text('intent'),
    sentiment: text('sentiment'),
    aiSummary: text('ai_summary'),
    suggestedAction: text('suggested_action'),
    analyzedBy: text('analyzed_by'),
  };
}
