/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Platform AI keys: what the super admin configures once for every workspace.
 *
 * Before this module the gateway only read keys stored inside the calling
 * workspace (personal -> tenant -> system). The super-admin "Anthropic API Key"
 * (ANTHROPIC_API_KEY) and the keys added under Super Admin -> Token Control
 * (`api_keys_registry`) were never consulted, so every workspace without its own
 * key answered "No AI provider is enabled" even though the platform had one.
 *
 * Sources, in this order:
 *   1. Token Control: active, primary, unexpired keys within their monthly budget
 *      whose `service` names a provider the gateway can call (openai, anthropic,
 *      groq, deepseek, opencode, subq ...).
 *   2. ANTHROPIC_API_KEY from the server environment, unless Token Control
 *      already supplies an anthropic key.
 *
 * `api_keys_registry` carries a read-all RLS policy and stores ciphertext only,
 * so the read is safe from any request context; the caller passes its own
 * client (#3405: this module does not import the raw pool).
 */
import { sql, type SQL } from 'drizzle-orm';
import { decrypt } from '@/lib/crypto';
import { logError } from '@/lib/errors-server';
import { getEncryptionKey } from './secrets';

export interface PlatformKey {
  provider: string;
  apiKey: string;
  source: 'token_control' | 'env';
}

export interface PlatformKeyClient {
  execute: (query: SQL) => Promise<{ rows?: unknown[] }>;
}

const TTL_MS = 60_000;
let cache: { at: number; keys: PlatformKey[] } | null = null;

/** Test hook: forget the cached key list. */
export function resetPlatformKeyCache(): void {
  cache = null;
}

export async function loadPlatformKeys(client: PlatformKeyClient, callableProviders: string[]): Promise<PlatformKey[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.keys;

  const known = new Set(callableProviders);
  const keys: PlatformKey[] = [];
  try {
    const result = await client.execute(sql`
      SELECT service, encrypted_key
        FROM api_keys_registry
       WHERE is_active = true
         AND is_primary = true
         AND (expires_at IS NULL OR expires_at > now())
         AND (monthly_budget_cents IS NULL OR monthly_budget_cents < 0 OR coalesce(current_month_cents, 0) < monthly_budget_cents)
       ORDER BY created_at
    `);
    for (const row of (result.rows ?? []) as { service: string; encrypted_key: string | null }[]) {
      const provider = String(row.service ?? '').trim().toLowerCase();
      if (!known.has(provider) || !row.encrypted_key || keys.some((k) => k.provider === provider)) continue;
      try {
        keys.push({ provider, apiKey: decrypt(row.encrypted_key, getEncryptionKey()), source: 'token_control' });
      } catch (err) {
        void logError({ error: err, context: `ai platform key decrypt (${provider})`, level: 'warning' });
      }
    }
  } catch (err) {
    // A platform-key outage must not break workspaces that have their own keys.
    void logError({ error: err, context: 'ai platform keys read', level: 'warning' });
  }

  const envAnthropic = process.env['ANTHROPIC_API_KEY']?.trim();
  if (envAnthropic && known.has('anthropic') && !keys.some((k) => k.provider === 'anthropic')) {
    keys.push({ provider: 'anthropic', apiKey: envAnthropic, source: 'env' });
  }

  // Same order the gateway tries its own providers in.
  const order = callableProviders;
  keys.sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
  cache = { at: Date.now(), keys };
  return keys;
}

/**
 * A workspace falls back to the platform only when it has no working setup of its
 * own: nothing enabled, or every enabled provider lacked a key. A workspace whose
 * own key was tried and failed keeps its own error instead of silently spending
 * the platform's quota.
 */
export function ownSetupMissing(errors: { message: string }[]): boolean {
  return errors.every((e) => e.message === 'no API key stored' || e.message.startsWith('secrets vault:'));
}
