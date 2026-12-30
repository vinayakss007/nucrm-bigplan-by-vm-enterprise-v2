/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Fetch available models from an AI provider's base URL.
 *   GET /api/tenant/ai/models?provider=openai&base_url=https://api.openai.com
 *   Header: X-API-Key: sk-...
 *
 * Supports:
 *   - OpenAI-compatible providers (OpenAI, Groq, OpenCode, etc.) — GET /v1/models
 *   - Anthropic — GET /v1/models (with x-api-key header)
 *   - Ollama — GET /api/tags
 *
 * Returns: { models: [{ id, name, owned_by? }] }
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { withApiRoute } from '@/lib/api/with-api-route';
import { getProviderKey } from '@/lib/ai/secrets';
import { openAIModelsUrl } from '@/lib/ai/openai-url';

interface ModelEntry {
  id: string;
  name: string;
  owned_by?: string;
}

const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  groq: 'https://api.groq.com/openai',
  ollama: 'http://localhost:11434',
  opencode: 'https://opencode.ai/zen',
  deepseek: 'https://api.deepseek.com',
  subq: 'https://api.subq.ai',
  freeai: 'https://www.freeai.com/api/v1',
};

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const denied = requirePerm(ctx, 'ai.use');
    if (denied) return denied;

    const provider = req.nextUrl.searchParams.get('provider');
    const baseUrlParam = req.nextUrl.searchParams.get('base_url')?.trim();
    // The settings UI sends an unsaved key by header; `api_key` query support is
    // retained for older clients. When neither is present, use the stored key.
    let apiKey = req.headers.get('x-api-key')?.trim()
      || req.nextUrl.searchParams.get('api_key')?.trim()
      || '';
    let storedBaseUrl = '';

    if (!provider) {
      return NextResponse.json({ error: 'provider is required' }, { status: 400 });
    }

    if (!apiKey || !baseUrlParam) {
      try {
        const stored = await getProviderKey(ctx.tenantId, provider, ctx.userId);
        if (!apiKey) apiKey = stored?.plaintext ?? '';
        storedBaseUrl = stored?.baseUrl ?? '';
      } catch (err) {
        return NextResponse.json({
          models: [],
          error: `Could not load the stored provider key: ${(err as Error).message}`,
        });
      }
    }

    const effectiveBase = (baseUrlParam || storedBaseUrl || DEFAULT_BASE_URLS[provider] || '')
      .replace(/\/+$/, '');
    if (!effectiveBase) {
      return NextResponse.json({ error: 'base_url is required for this provider' }, { status: 400 });
    }

    let models: ModelEntry[] = [];

    if (provider === 'ollama') {
      // Ollama: GET /api/tags
      try {
        const res = await safeFetch(`${effectiveBase}/api/tags`, {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
        });
        if (res.ok) {
          const data = await res.json();
          models = (data.models ?? []).map((m: { name: string }) => ({
            id: m.name,
            name: m.name,
            owned_by: 'ollama',
          }));
        }
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return NextResponse.json({ error: 'Blocked: base_url points to a disallowed host' }, { status: 400 });
        }
        // Ollama might not be running
        return NextResponse.json({ models: [], error: 'Could not connect to Ollama. Is it running?' });
      }
    } else if (provider === 'anthropic') {
      // Anthropic doesn't have a public /v1/models endpoint, return known models
      models = [
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', owned_by: 'anthropic' },
        { id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet', owned_by: 'anthropic' },
        { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', owned_by: 'anthropic' },
        { id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', owned_by: 'anthropic' },
        { id: 'claude-3-haiku-20240307', name: 'Claude 3 Haiku', owned_by: 'anthropic' },
      ];
    } else {
      // OpenAI-compatible: GET /v1/models (OpenAI, Groq, OpenCode, etc.)
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (apiKey) {
          headers['Authorization'] = `Bearer ${apiKey}`;
        }
        const res = await safeFetch(openAIModelsUrl(effectiveBase), {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10000),
        });
        if (res.ok) {
          const data = await res.json();
          models = (data.data ?? []).map((m: { id: string; owned_by?: string }) => ({
            id: m.id,
            name: m.id,
            owned_by: m.owned_by,
          }));
          // Sort alphabetically
          models.sort((a, b) => a.id.localeCompare(b.id));
        } else {
          const text = await res.text().catch((err: unknown) => {
            void logError({ error: err, context: 'tenant/ai/models:text-parse', level: 'warning' });
            return '';
          });
          return NextResponse.json({
            models: [],
            error: `Provider returned ${res.status}: ${text.slice(0, 200)}`,
          });
        }
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return NextResponse.json({ error: 'Blocked: base_url points to a disallowed host' }, { status: 400 });
        }
        return NextResponse.json({
          models: [],
          error: `Could not connect to ${openAIModelsUrl(effectiveBase)}: ${(err as Error).message}`,
        });
      }
    }

    return NextResponse.json({ models, base_url: effectiveBase });
  } catch (err) {
    return apiError(err);
  }
});
