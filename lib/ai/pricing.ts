/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Token pricing for the AI gateway (#4769 split it out of gateway.ts so the
 * gateway could take the prompt-redaction step without crossing the 500-line
 * ratchet).
 */

/** Approximate cost per 1K tokens (USD cents × 100 = sub-cent precision). */
export const COST_PER_1K_TOKENS: Record<string, { in: number; out: number }> = {
  // OpenAI
  'gpt-4o-mini':              { in: 1.5,  out: 6.0 },
  'gpt-4o':                   { in: 25.0, out: 100.0 },
  // Anthropic
  'claude-3-5-haiku-20241022':  { in: 8.0,  out: 40.0 },
  'claude-3-5-sonnet-latest':   { in: 30.0, out: 150.0 },
  'claude-3-5-sonnet-20241022': { in: 30.0, out: 150.0 },
  // Groq (priced per the official table; rough)
  'llama-3.1-70b-versatile':  { in: 5.9,  out: 7.9 },
  'llama-3.1-8b-instant':     { in: 0.5,  out: 0.8 },
  // Ollama is self-hosted — zero
  'llama3.1:8b':              { in: 0.0,  out: 0.0 },
  // OpenCode — platform-provided AI (cost tracked via credits)
  'opencode':                 { in: 0.0,  out: 0.0 },
  // DeepSeek
  'deepseek-chat':            { in: 0.14, out: 0.28 },
};

export function estimateCostCents(model: string, tokensIn: number, tokensOut: number): number {
  const rate = COST_PER_1K_TOKENS[model];
  if (!rate) return Math.round((tokensIn + tokensOut) * 0.001); // fallback heuristic
  return Math.round(((tokensIn * rate.in) + (tokensOut * rate.out)) / 10);
}
