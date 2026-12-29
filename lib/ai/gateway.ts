/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Multi-provider AI Gateway
 *
 * Single entry point for every AI capability in the product (auto-draft,
 * lead scoring, predict-deal, suggest-followup, summarize, …).
 *
 * Replaces the previous direct call to Anthropic in app/api/tenant/ai/route.ts.
 *
 * Providers:
 *   • OpenAI    — POST {base}/v1/chat/completions   (Bearer auth)
 *   • Anthropic — POST {base}/v1/messages           (x-api-key header)
 *   • Groq      — OpenAI-compatible chat.completions endpoint
 *   • Ollama    — POST {base}/api/chat               (no key; self-hosted)
 *
 * Fallback chain:
 *   1. If `provider` is supplied, try that first.
 *   2. Otherwise iterate enabled providers ascending by `fallback_priority`.
 *   3. On per-attempt failure (5xx / network / auth) try the next one.
 *   4. On 4xx that's not auth (e.g. 400 invalid request), surface immediately.
 *
 * Every attempt writes one row to `ai_activity` so /tenant/ai/activity
 * sees the full history including fallbacks.
 *
 * Token-budget gates remain via lib/ai/common.ts (checkTokenAndLimits +
 * recordUsage) — they live one level above this gateway.
 */
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema/core';
import { eq } from 'drizzle-orm';
import { getProviderKey, type KeyType } from './secrets';
import { deductCredits, isCentralizedProvider, releaseCredits, reserveCredits } from './credits';
import { safeFetch } from '@/lib/security/ssrf';
import { logActivity } from './activity-log';
import { openAIChatCompletionsUrl } from './openai-url';
import { providerErrorDetail } from './provider-error';
import { estimateCostCents } from './pricing';
import { createRedactor } from './prompt-redaction';
import { loadPlatformKeys, ownSetupMissing, type PlatformKey } from './platform-fallback';

export type GatewayMessage = { role: 'user' | 'assistant'; content: string };

export interface GatewayRequest {
  tenantId: string;
  userId: string | null;
  /** Capability name — written to ai_activity.action ('draft', 'lead_scoring', …) */
  action: string;
  /** Force a specific provider; otherwise fallback chain is used. Any string accepted — unknown providers use OpenAI-compatible format. */
  provider?: string;
  /** Override the provider's default model */
  model?: string;
  /** System prompt — pulled out of `messages` for providers that take it separately */
  system?: string;
  messages: GatewayMessage[];
  max_tokens?: number;
  temperature?: number;
  /** Optional record this call is about (entity_type/id are written to ai_activity) */
  entityType?: string;
  entityId?: string;
  /** Free-form details written to ai_activity.metadata */
  metadata?: Record<string, unknown>;
}

export interface GatewayResponse {
  text: string;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  /** Number of providers tried before this one succeeded (0 = first try) */
  fallbacksUsed: number;
  /** Inserted ai_activity row id of the successful attempt */
  activityId: string | null;
}

export class GatewayError extends Error {
  code:
    | 'no_provider_enabled'
    | 'no_key_for_provider'
    | 'all_providers_failed'
    | 'invalid_request'
    | 'unknown';
  provider?: string;
  status?: number;
  /** Per-provider attempts behind an all_providers_failed error (for user-facing classification). */
  attempts?: { provider: string; message: string; status?: number }[];
  constructor(code: GatewayError['code'], message: string, opts: { provider?: string; status?: number; attempts?: { provider: string; message: string; status?: number }[] } = {}) {
    super(message);
    this.code = code;
    this.name = 'GatewayError';
    if (opts.provider) this.provider = opts.provider;
    if (opts.status) this.status = opts.status;
    if (opts.attempts) this.attempts = opts.attempts;
  }
}

// ── Provider config (lives in tenants.settings.ai_providers) ──────────────

interface ProviderConfig {
  enabled: boolean;
  default_model: string;
  temperature: number;
  max_tokens: number;
  fallback_priority: number;
  base_url?: string;
}

const PROVIDER_DEFAULTS: Record<string, ProviderConfig> = {
  openai:    { enabled: false, default_model: 'gpt-4o-mini',              temperature: 0.4, max_tokens: 1024, fallback_priority: 1 },
  anthropic: { enabled: false, default_model: 'claude-3-5-sonnet-latest', temperature: 0.4, max_tokens: 1024, fallback_priority: 2 },
  groq:      { enabled: false, default_model: 'llama-3.1-70b-versatile',  temperature: 0.4, max_tokens: 1024, fallback_priority: 3 },
  ollama:    { enabled: false, default_model: 'llama3.1:8b',              temperature: 0.4, max_tokens: 1024, fallback_priority: 4, base_url: 'http://localhost:11434' },
  opencode:  { enabled: false, default_model: 'deepseek-v4-flash-free',   temperature: 0.4, max_tokens: 1024, fallback_priority: 5, base_url: 'https://opencode.ai/zen' },
  deepseek:  { enabled: false, default_model: 'deepseek-chat',            temperature: 0.4, max_tokens: 1024, fallback_priority: 6, base_url: 'https://api.deepseek.com' },
  // SubQ rejects any temperature but 1 ("Unsupported value: 'temperature'
  // must be 1"), so the field is omitted for it in callProvider; the shown
  // value is the provider's own default rather than a knob we control.
  subq:      { enabled: false, default_model: 'subq-savant-1.4',          temperature: 1,   max_tokens: 1024, fallback_priority: 7, base_url: 'https://api.subq.ai' },
};

async function loadProviderConfigs(tenantId: string): Promise<Record<string, ProviderConfig>> {
  const [t] = await db.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  const stored = ((t?.settings as Record<string, unknown> | null) ?? {})['ai_providers'] as Record<string, Partial<ProviderConfig>> | undefined ?? {};
  const out: Record<string, ProviderConfig> = {};
  // Load named provider defaults first
  for (const id of Object.keys(PROVIDER_DEFAULTS)) {
    out[id] = { ...PROVIDER_DEFAULTS[id as keyof typeof PROVIDER_DEFAULTS], ...(stored[id] ?? {}) } as ProviderConfig;
  }
  // Load any custom providers from stored config
  for (const [id, cfg] of Object.entries(stored)) {
    if (!out[id]) {
      out[id] = { enabled: false, default_model: '', temperature: 0.4, max_tokens: 1024, fallback_priority: 99, ...cfg } as ProviderConfig;
    }
  }
  return out;
}

/** Pick the order to try providers in. Forced provider goes first, then enabled ones by fallback_priority asc. */
function buildProviderChain(
  configs: Record<string, ProviderConfig>,
  forced?: string,
): string[] {
  const enabled = Object.keys(configs)
    .filter(id => configs[id]!.enabled)
    .sort((a, b) => configs[a]!.fallback_priority - configs[b]!.fallback_priority);

  if (!forced) return enabled;
  return [forced, ...enabled.filter(id => id !== forced)];
}

export const CALLABLE_PROVIDER_IDS = Object.keys(PROVIDER_DEFAULTS); // platform keys are matched against these
// ── Provider implementations ──────────────────────────────────────────────

export { openAIChatCompletionsUrl, openAIModelsUrl } from './openai-url';

interface ProviderCall {
  text: string;
  tokensIn: number;
  tokensOut: number;
  model: string;
}

async function callOpenAILike(
  baseUrl: string,
  apiKey: string,
  model: string,
  system: string | undefined,
  messages: GatewayMessage[],
  max_tokens: number,
  temperature: number | undefined,
): Promise<ProviderCall> {
  const body = {
    model,
    max_tokens,
    // Omitted for providers that reject a non-default value (SubQ: only 1).
    ...(temperature !== undefined ? { temperature } : {}),
    messages: [
      ...(system ? [{ role: 'system' as const, content: system }] : []),
      ...messages,
    ],
  };
  const url = openAIChatCompletionsUrl(baseUrl);
  const res = await safeFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GatewayError(res.status === 401 || res.status === 403 ? 'no_key_for_provider' : 'all_providers_failed',
      providerErrorDetail(res.status, text, url),
      { status: res.status });
  }
  const data = await res.json();
  // #4702: empty content cut by 'length' is exhausted reasoning, not an answer.
  if (!data.choices?.[0]?.message?.content && data.choices?.[0]?.finish_reason === 'length') throw new GatewayError('all_providers_failed', 'reasoning exhausted max_tokens before any answer', { status: 502 });
  return {
    text: data.choices?.[0]?.message?.content ?? '',
    tokensIn: data.usage?.prompt_tokens ?? 0,
    tokensOut: data.usage?.completion_tokens ?? 0,
    model: data.model ?? model,
  };
}

async function callAnthropic(
  apiKey: string,
  model: string,
  system: string | undefined,
  messages: GatewayMessage[],
  max_tokens: number,
  temperature: number,
): Promise<ProviderCall> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens,
      temperature,
      ...(system ? { system } : {}),
      messages: messages.map(m => ({ role: m.role, content: m.content })),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GatewayError(res.status === 401 || res.status === 403 ? 'no_key_for_provider' : 'all_providers_failed',
      `${res.status} ${text.slice(0, 200)}`,
      { status: res.status });
  }
  const data = await res.json();
  return {
    text: data.content?.[0]?.text ?? '',
    tokensIn: data.usage?.input_tokens ?? 0,
    tokensOut: data.usage?.output_tokens ?? 0,
    model: data.model ?? model,
  };
}

async function callOllama(
  baseUrl: string,
  model: string,
  system: string | undefined,
  messages: GatewayMessage[],
  max_tokens: number,
  temperature: number,
): Promise<ProviderCall> {
  const res = await safeFetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      options: { temperature, num_predict: max_tokens },
      messages: [
        ...(system ? [{ role: 'system' as const, content: system }] : []),
        ...messages,
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const _text = await res.text().catch(() => '');
    throw new GatewayError('all_providers_failed', `Provider returned status ${res.status}`, { status: res.status });
  }
  const data = await res.json();
  return {
    text: data.message?.content ?? '',
    tokensIn: data.prompt_eval_count ?? 0,
    tokensOut: data.eval_count ?? 0,
    model: data.model ?? model,
  };
}

async function callProvider(
  provider: string,
  cfg: ProviderConfig,
  apiKey: string,
  baseUrlOverride: string | null,
  modelOverride: string | null,
  req: GatewayRequest,
): Promise<ProviderCall> {
  const model = req.model ?? modelOverride ?? cfg.default_model;
  const max_tokens = req.max_tokens ?? cfg.max_tokens;
  const temperature = req.temperature ?? cfg.temperature;
  // SubQ refuses any temperature but 1 (even call-site overrides); omit it.
  const openAiTemperature = provider === 'subq' ? undefined : temperature;

  // Known providers with special API handling
  if (provider === 'anthropic') {
    return callAnthropic(apiKey, model, req.system, req.messages, max_tokens, temperature);
  }
  if (provider === 'ollama') {
    const url = baseUrlOverride || cfg.base_url || 'http://localhost:11434';
    return callOllama(url, model, req.system, req.messages, max_tokens, temperature);
  }

  // Everything else (openai, groq, opencode, custom, any new provider) → OpenAI-compatible
  const url = baseUrlOverride || cfg.base_url || getDefaultBaseUrl(provider);
  return callOpenAILike(url, apiKey, model, req.system, req.messages, max_tokens, openAiTemperature);
}

/** Fallback base URLs for named providers. Custom providers must supply a base_url. */
function getDefaultBaseUrl(provider: string): string {
  switch (provider) {
    case 'openai':    return 'https://api.openai.com';
    case 'groq':      return 'https://api.groq.com/openai';
    case 'opencode':  return 'https://opencode.ai/zen';
    case 'deepseek':  return 'https://api.deepseek.com';
    case 'subq':      return 'https://api.subq.ai';
    default:          return '';  // custom providers must have base_url set
  }
}

// ── Public entry point ────────────────────────────────────────────────────

export async function chat(req: GatewayRequest): Promise<GatewayResponse> {
  if (!Array.isArray(req.messages) || req.messages.length === 0) {
    throw new GatewayError('invalid_request', 'messages must be a non-empty array');
  }

  // #4769: prompts are CRM data. Redact PII before anything leaves the process;
  // the mapping is per call, so only this caller can restore its placeholders.
  const redactor = createRedactor();
  const outbound: GatewayRequest = {
    ...req,
    system: req.system === undefined ? undefined : redactor.redact(req.system),
    messages: req.messages.map((m) => ({ ...m, content: redactor.redact(m.content) })),
  };
  // Counts are safe to store; the values never are.
  const metadata = { ...(req.metadata ?? {}), pii_redacted: redactor.counts };

  // Check if using centralized credits for the requested/first provider.
  // #3359: admission is a *claim* against the balance, not a read of it. The
  // bare check let N concurrent calls all pass on the same snapshot and then
  // each settle, so the tenant overspent the hard cap by up to N x the balance.
  let reservedTokens = 0;
  let settled = false;
  const isCentralized = await isCentralizedProvider(req.tenantId, req.provider ?? '');
  if (isCentralized) {
    const estimatedTokens = req.max_tokens ?? 1024;
    const reservation = await reserveCredits(req.tenantId, estimatedTokens);
    if (!reservation.allowed) {
      throw new GatewayError('no_key_for_provider', reservation.reason ?? 'Insufficient credits');
    }
    reservedTokens = reservation.reserved;
  }

  // Anything that leaves here without settling the claim hands it back, or a
  // provider outage quietly eats the tenant's quota.
  try {
    const configs = await loadProviderConfigs(req.tenantId);
    const chain = buildProviderChain(configs, req.provider);
    const platformKeys = await loadPlatformKeys(db, CALLABLE_PROVIDER_IDS);

    if (chain.length === 0 && platformKeys.length === 0) {
      throw new GatewayError('no_provider_enabled', 'No AI provider is enabled. Configure one at /tenant/settings/ai-providers, or ask the platform admin to add a key under Super Admin -> Token Control.');
    }

    const errors: { provider: string; message: string; status?: number }[] = [];
    const attempts: { provider: string; platform?: PlatformKey }[] = [
      ...chain.map((provider) => ({ provider })),
      ...platformKeys.map((platform) => ({ provider: platform.provider, platform })),
    ];

    for (let i = 0; i < attempts.length; i++) {
      const { provider, platform } = attempts[i]!;
      if (platform && !ownSetupMissing(errors)) break;
      const cfg = configs[provider] ?? { enabled: false, default_model: '', temperature: 0.4, max_tokens: 1024, fallback_priority: 99 };
      const start = Date.now();

      let keyData: { plaintext: string; baseUrl: string | null; modelOverride: string | null; keyType: KeyType } | null = null;
      try {
        keyData = platform
          ? { plaintext: platform.apiKey, baseUrl: null, modelOverride: null, keyType: 'system' }
          : await getProviderKey(req.tenantId, provider, req.userId ?? undefined);
      } catch (err) {
        errors.push({ provider, message: `secrets vault: ${(err as Error).message}` });
        // Log a stub activity row so the failure shows up in the audit
        await logActivity({
          tenantId: req.tenantId, userId: req.userId, action: req.action,
          provider, model: req.model ?? cfg.default_model,
          status: 'error', tokensIn: 0, tokensOut: 0, costCents: 0, latencyMs: 0,
          entityType: req.entityType ?? null, entityId: req.entityId ?? null,
          errorMessage: `vault: ${(err as Error).message}`,
          metadata: { ...(req.metadata ?? {}), attempt: i },
        });
        continue;
      }

      if (!keyData && provider !== 'ollama' && provider !== 'opencode') {
        errors.push({ provider, message: 'no API key stored' });
        continue;
      }

      const apiKey = keyData?.plaintext ?? '';
      const baseUrlOverride = keyData?.baseUrl ?? null;
      const modelOverride = keyData?.modelOverride ?? null;

      try {
        const result = await callProvider(provider, cfg, apiKey, baseUrlOverride, modelOverride, outbound);
        const latencyMs = Date.now() - start;
        const costCents = estimateCostCents(result.model, result.tokensIn, result.tokensOut);

        const activityId = await logActivity({
          tenantId: req.tenantId, userId: req.userId, action: req.action,
          provider, model: result.model,
          status: i === 0 ? 'success' : 'fallback_used',
          tokensIn: result.tokensIn, tokensOut: result.tokensOut,
          costCents, latencyMs,
          entityType: req.entityType ?? null, entityId: req.entityId ?? null,
          errorMessage: null,
          metadata: { ...metadata, attempt: i, fallback_chain: chain, key_type: keyData?.keyType, key_source: platform?.source ?? 'workspace', model_override: modelOverride },
        });

        // Settle against the pool the call was admitted on. When a fallback from
        // a non-centralized provider served it, nothing bills and the claim
        // belongs back on the pool that was charged for it.
        const providerIsCentralized = await isCentralizedProvider(req.tenantId, provider);
        if (providerIsCentralized) {
          const deducted = await deductCredits({
            tenantId: req.tenantId,
            userId: req.userId,
            action: req.action,
            provider,
            model: result.model,
            tokensIn: result.tokensIn,
            tokensOut: result.tokensOut,
            costCents,
            activityId,
            reservedTokens,
          });
          // A rolled-back transaction billed nothing, so the claim is still ours
          // to return rather than to keep out of the balance.
          if (deducted.success) settled = true;
        }

        return {
          text: redactor.restore(result.text),
          provider,
          model: result.model,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          latencyMs,
          fallbacksUsed: i,
          activityId,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const message = (err as Error).message;
        const status = (err as GatewayError).status;
        errors.push({ provider, message, status });

        await logActivity({
          tenantId: req.tenantId, userId: req.userId, action: req.action,
          provider, model: req.model ?? cfg.default_model,
          status: status === 429 ? 'rate_limited' : 'error',
          tokensIn: 0, tokensOut: 0, costCents: 0, latencyMs,
          entityType: req.entityType ?? null, entityId: req.entityId ?? null,
          errorMessage: message.slice(0, 1000),
          metadata: { ...metadata, attempt: i, fallback_chain: chain, key_type: keyData?.keyType, key_source: platform?.source ?? 'workspace', model_override: modelOverride },
        });

        // 400 / 422 (and other non-auth 4xx) are fatal — bail out
        if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429) {
          throw new GatewayError('invalid_request', `${provider}: ${message}`, { provider, status });
        }
        // Otherwise keep going down the chain
      }
    }

    throw new GatewayError(
      'all_providers_failed',
      `All providers failed: ${errors.map(e => `${e.provider}(${e.message})`).join('; ')}`,
      { attempts: errors },
    );
  } finally {
    if (reservedTokens > 0 && !settled) {
      await releaseCredits(req.tenantId, reservedTokens);
    }
  }
}

/** Convenience helper for the very common 'one-shot' chat with a system prompt. */
export async function complete(req: Omit<GatewayRequest, 'messages'> & { user: string }): Promise<GatewayResponse> {
  return chat({ ...req, messages: [{ role: 'user', content: req.user }] });
}
