/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI Providers (admin only)
 *   GET   /api/tenant/admin/ai-providers
 *   PATCH /api/tenant/admin/ai-providers
 *   DELETE /api/tenant/admin/ai-providers?provider=openai   (clears the stored key)
 *
 * Storage:
 *   - Provider config (enabled, default_model, temperature, max_tokens,
 *     fallback_priority) lives on tenants.settings.ai_providers via jsonb_set.
 *   - API keys live in ai_provider_secrets (encrypted with AES-256-GCM via
 *     lib/ai/secrets.ts). Plain `api_key` is accepted on PATCH but never
 *     echoed back; the response only ever exposes a masked …last4 prefix.
 *
 * The Ollama "key" is a base_url, not a secret — stored alongside the
 * ciphertext column so the gateway can resolve it without a second query.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/middleware';
import { logError } from '@/lib/errors-server';
import { db } from '@/drizzle/db';
import { tenants } from '@/drizzle/schema';
import { and, eq, sql } from 'drizzle-orm';
import { apiError } from '@/lib/api-error';
import { logAudit } from '@/lib/audit';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateAiProvidersSchema } from '@/lib/api/schemas';
import {
  setProviderKey,
  deleteProviderKey,
  listProviderKeyMeta,
  SecretsVaultError,
} from '@/lib/ai/secrets';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { concurrencyGuard } from '@/lib/api/concurrency';
import { withApiRoute } from '@/lib/api/with-api-route';

/** Named providers with built-in defaults. Any other key in the config is a custom provider. */
const NAMED_PROVIDERS = ['openai', 'anthropic', 'groq', 'ollama', 'opencode', 'subq', 'freeai'];

interface IncomingProvider {
  enabled?: boolean;
  default_model?: string;
  temperature?: number;
  max_tokens?: number;
  fallback_priority?: number;
  api_key?: string;
  base_url?: string;
}

const DEFAULTS: Record<string, {
  enabled: boolean;
  default_model: string;
  temperature: number;
  max_tokens: number;
  fallback_priority: number;
  base_url?: string;
}> = {
  openai:    { enabled: false, default_model: 'gpt-4o-mini',              temperature: 0.4, max_tokens: 1024, fallback_priority: 1 },
  anthropic: { enabled: false, default_model: 'claude-3-5-sonnet-latest', temperature: 0.4, max_tokens: 1024, fallback_priority: 2 },
  groq:      { enabled: false, default_model: 'llama-3.1-70b-versatile',  temperature: 0.4, max_tokens: 1024, fallback_priority: 3 },
  ollama:    { enabled: false, default_model: 'llama3.1:8b',              temperature: 0.4, max_tokens: 1024, fallback_priority: 4, base_url: 'http://localhost:11434' },
  opencode:  { enabled: false, default_model: 'deepseek-v4-flash-free',   temperature: 0.4, max_tokens: 1024, fallback_priority: 5, base_url: 'https://opencode.ai/zen' },
  subq:      { enabled: false, default_model: 'subq-savant-1.4',          temperature: 1,   max_tokens: 1024, fallback_priority: 7, base_url: 'https://api.subq.ai' },
  freeai:    { enabled: false, default_model: 'auto/coding:free',         temperature: 0.4, max_tokens: 1024, fallback_priority: 8, base_url: 'https://www.freeai.com/api/v1' },
};

export const GET = withApiRoute(async (req: NextRequest) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const [t] = await db
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);
    const stored = ((t?.settings as Record<string, unknown> | null) ?? {})['ai_providers'] as Record<string, Record<string, unknown>> | undefined ?? {};
    const keys = await listProviderKeyMeta(ctx.tenantId, ctx.userId);

    const providers: Record<string, unknown> = {};
    // Merge named defaults + stored config
    const allProviderIds = new Set([...NAMED_PROVIDERS, ...Object.keys(stored), ...Object.keys(keys)]);
    for (const id of allProviderIds) {
      const defaults = DEFAULTS[id] ?? { enabled: false, default_model: '', temperature: 0.4, max_tokens: 1024, fallback_priority: 99 };
      providers[id] = {
        ...defaults,
        ...(stored[id] ?? {}),
        api_key_present: keys[id]?.present ?? false,
        api_key_prefix: keys[id]?.keyPrefix ?? null,
        rotated_at: keys[id]?.rotatedAt ?? null,
        key_type: keys[id]?.keyType ?? null,
        model_override: keys[id]?.modelOverride ?? null,
        // base_url from secrets table takes precedence
        ...(keys[id]?.baseUrl ? { base_url: keys[id]!.baseUrl } : {}),
      };
    }

    return NextResponse.json({ providers });
  } catch (err) {
    return apiError(err);
  }
});

export const PATCH = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'ai-providers', 'patch');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    let body;
    try { body = await readJsonBody(req); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
    const parsed = validateBody(updateAiProvidersSchema, body);
    if (parsed instanceof NextResponse) return parsed;
    const incoming = parsed.data.providers;

    const expectedUpdatedAt = body.expectedUpdatedAt ?? body._updated_at;

    // Split incoming payload into:
    //   - configPatch (written to tenants.settings.ai_providers via jsonb_set)
    //   - keyUpdates  (written to ai_provider_secrets via the vault)
    const configPatch: Record<string, Record<string, unknown>> = {};
    const keyUpdates: Array<{ provider: string; apiKey?: string; baseUrl?: string; modelOverride?: string }> = [];

    // Accept any provider key from the incoming payload (named or custom)
    const allIds = Object.keys(incoming as Record<string, unknown>);

    for (const id of allIds) {
      const raw = (incoming as Record<string, unknown>)[id];
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as IncomingProvider;

      const cfg: Record<string, unknown> = {};
      if (typeof p['enabled'] === 'boolean') cfg['enabled'] = p['enabled'];
      if (typeof p['default_model'] === 'string' && p['default_model'].trim()) {
        cfg['default_model'] = p['default_model'].trim().slice(0, 200);
      }
      if (typeof p['temperature'] === 'number') {
        cfg['temperature'] = p['temperature'];
      }
      if (typeof p['max_tokens'] === 'number') {
        cfg['max_tokens'] = p['max_tokens'];
      }
      if (typeof p['fallback_priority'] === 'number') {
        cfg['fallback_priority'] = p['fallback_priority'];
      }
      if (Object.keys(cfg).length > 0) configPatch[id] = cfg;

      // Key handling — keys never land in tenants.settings; they go in the vault.
      const update: { provider: string; apiKey?: string; baseUrl?: string; modelOverride?: string } = { provider: id };
      let touched = false;
      if (typeof p['api_key'] === 'string') {
        const trimmed = p['api_key'].trim();
        if (trimmed.length > 0) {
          update.apiKey = trimmed;
          touched = true;
        }
      }
      // base_url accepted for ALL providers (not just ollama/opencode)
      if (typeof p['base_url'] === 'string') {
        const url = p['base_url'].trim();
        update.baseUrl = url;
        // If provider has a base_url but no API key, store empty key (for self-hosted)
        if (!update.apiKey) update.apiKey = '';
        touched = true;
      }
      if (touched) keyUpdates.push(update);
    }

    // 1. Persist non-secret config via jsonb_set merge (preserve sibling keys).
    if (Object.keys(configPatch).length > 0) {
      const guardResponse = await concurrencyGuard(db, tenants, ctx.tenantId, ctx.tenantId, expectedUpdatedAt);
      if (guardResponse) return guardResponse;

      const updatedAtGuard = concurrencyGuard(tenants, expectedUpdatedAt);

      const [updated] = await db
        .update(tenants)
        .set({
          settings: sql`
            jsonb_set(
              COALESCE(${tenants.settings}, '{}'::jsonb),
              '{ai_providers}',
              COALESCE(${tenants.settings}->'ai_providers', '{}'::jsonb) || ${JSON.stringify(configPatch)}::jsonb
            )
          `,
          updatedAt: new Date(),
        })
        .where(and(eq(tenants.id, ctx.tenantId), ...(updatedAtGuard ? [updatedAtGuard] : [])))
        .returning({ id: tenants.id });

      if (!updated) return NextResponse.json({ error: 'Conflicts with another update' }, { status: 409 });
    }

    // 2. Persist keys via the secrets vault.
    const updatedProviders: string[] = [];
    for (const u of keyUpdates) {
      try {
        await setProviderKey(ctx.tenantId, u.provider, u.apiKey ?? '', {
          baseUrl: u.baseUrl,
          userId: ctx.userId,
        });
        updatedProviders.push(u.provider);
      } catch (err) {
        if (err instanceof SecretsVaultError && err.code === 'encryption_key_missing') {
          return NextResponse.json({
            error: 'Server is not configured to store API keys. Set ENCRYPTION_KEY (>=32 chars) and retry.',
          }, { status: 503 });
        }
        throw err;
      }
    }

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'update_ai_providers',
      entityType: 'tenant',
      newData: {
        config_keys: Object.keys(configPatch),
        keys_rotated: updatedProviders,
      },
    });

    return NextResponse.json({ ok: true, config: Object.keys(configPatch), keys_rotated: updatedProviders });
  } catch (err) {
    void logError({ error: err, context: 'ai-providers PATCH' });
    return apiError(err);
  }
});

export const DELETE = withApiRoute(async (req: NextRequest) => {
  try {
  const limited = await rateLimitMutating(req, 'ai-providers', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    if (!ctx.isAdmin) return NextResponse.json({ error: 'Admin required' }, { status: 403 });

    const provider = req.nextUrl.searchParams.get('provider');
    if (!provider) {
      return NextResponse.json({ error: 'provider query param required' }, { status: 400 });
    }

    // Remove both the stored key and the provider's config entry. Removing
    // only the key left the custom provider in tenants.settings.ai_providers,
    // so it reappeared on the next GET.
    const [tenantRow] = await db
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1);
    const storedProviders = (((tenantRow?.settings as Record<string, unknown> | null) ?? {})['ai_providers'] ?? {}) as Record<string, unknown>;
    const hadConfig = Object.prototype.hasOwnProperty.call(storedProviders, provider);
    if (hadConfig) {
      await db
        .update(tenants)
        .set({
          settings: sql`jsonb_set(COALESCE(${tenants.settings}, '{}'::jsonb), '{ai_providers}', COALESCE(${tenants.settings}->'ai_providers', '{}'::jsonb) - ${provider})`,
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, ctx.tenantId));
    }
    await deleteProviderKey(ctx.tenantId, provider);

    // Also remove the provider's non-secret config so a deleted custom provider does not
    // come back on reload (GET merges stored config keys).
    await db
      .update(tenants)
      .set({
        settings: sql`COALESCE(${tenants.settings}, '{}'::jsonb) #- array['ai_providers', ${provider}]::text[]`,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, ctx.tenantId));

    await logAudit({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'delete_ai_provider_key',
      entityType: 'tenant',
      newData: { provider, removed_config: hadConfig },
    });

    return NextResponse.json({ ok: true, provider, removed_config: hadConfig });
  } catch (err) {
    return apiError(err);
  }
});
