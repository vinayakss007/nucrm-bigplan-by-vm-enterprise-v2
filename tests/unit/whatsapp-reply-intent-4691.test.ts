/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4691 — an inbound WhatsApp reply's intent analysis is stored on the message
 * metadata and read back by the conversation projection.
 */
import { describe, it, expect } from 'vitest';
import type { ReplyAnalysis } from '@/lib/lead-warming/reply-analyzer';
import { whatsappReplyMetadataPatch, readWhatsAppReplyInsight } from '@/lib/whatsapp/reply-metadata';

const ANALYSIS: ReplyAnalysis = {
  intent: 'interested',
  intentConfidence: 82,
  sentiment: 'positive',
  sentimentScore: 65,
  summary: 'Asks for pricing on the pro plan',
  suggestedAction: 'Send the pricing sheet',
  extractedEntities: {},
  requiresFollowUp: true,
  analyzedBy: 'ai',
};

describe('whatsapp reply insight metadata', () => {
  it('round-trips the fields the projection shows', () => {
    const insight = readWhatsAppReplyInsight(whatsappReplyMetadataPatch(ANALYSIS));
    expect(insight).toEqual({
      intent: 'interested',
      sentiment: 'positive',
      aiSummary: 'Asks for pricing on the pro plan',
      suggestedAction: 'Send the pricing sheet',
      analyzedBy: 'ai',
    });
  });

  it('keeps the deterministic fallback labelled, so rules output is never read as AI', () => {
    const patch = whatsappReplyMetadataPatch({ ...ANALYSIS, analyzedBy: 'rules' });
    expect(patch.analyzed_by).toBe('rules');
  });

  it('reads the raw provider body (no insight) as nothing, not as a crash', () => {
    expect(readWhatsAppReplyInsight({ id: 'wamid.1', type: 'text' })).toEqual({
      intent: null, sentiment: null, aiSummary: null, suggestedAction: null, analyzedBy: null,
    });
    expect(readWhatsAppReplyInsight(null).intent).toBeNull();
    expect(readWhatsAppReplyInsight('not-an-object').intent).toBeNull();
  });
});
