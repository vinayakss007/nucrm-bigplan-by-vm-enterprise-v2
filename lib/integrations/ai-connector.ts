/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI Connector — Universal API Adapter (Legacy)
 *
 * NOTE: The plugin system (lib/plugins/) is now the proper way to connect
 * custom APIs. Users should create plugins with explicit endpoint definitions
 * rather than relying on this AI-based auto-discovery. This connector remains
 * as a fallback for unknown built-in providers in the integrations system.
 *
 * When no built-in handler exists for a provider, this connector:
 * 1. Reads the provider's API docs (if available)
 * 2. Uses AI to understand the API schema
 * 3. Dynamically crafts the correct API call
 *
 * This means ANY service with a REST API can be used.
 */

import { z } from 'zod';
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { chat } from '@/lib/ai/gateway';
import { logger } from '@/lib/logger';
import type { IntegrationInstance, ActionResult } from './types';

interface ApiPattern {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  authType: string;
}

export async function aiConnector(
  instance: IntegrationInstance,
  action: string,
  params: Record<string, unknown>
): Promise<ActionResult> {
  const baseUrl = instance.config['base_url'] || instance.config['baseUrl'] || guessBaseUrl(instance.providerId);
  const apiKey = instance.config['api_key'] || instance.config['token'] || instance.config['apiKey'] || '';
  const providerName = instance.providerId;

  // Remember the most-informative HTTP error observed while probing so we can
  // surface a real status/body instead of masking it as a generic "could not
  // connect" failure when no pattern succeeds.
  // A holder, not a `let`: the assignment happens inside `attempt`, and TS's
  // narrowing does not track closure writes.
  const probe: { httpError: { status: number; error: string } | null } = { httpError: null };

  const attempt = async (patterns: ApiPattern[]): Promise<ActionResult | null> => {
    for (const pattern of patterns) {
      try {
        // pattern.url is derived from tenant-supplied config: guard against SSRF.
        const res = await safeFetch(pattern.url, {
          method: pattern.method,
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...pattern.headers,
            ...(apiKey ? { 'Authorization': pattern.authType === 'bearer'
              ? `Bearer ${apiKey}`
              : pattern.authType === 'basic'
              ? `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`
              : pattern.authType === 'header'
              ? apiKey
              : `Bearer ${apiKey}` } : {}),
          },
          body: pattern.method !== 'GET' ? JSON.stringify(pattern.body) : undefined,
        });
  
        const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  
        if (res.ok || res.status === 201) {
          return { success: true, data, raw: { status: res.status, headers: Object.fromEntries(res.headers) } };
        }
  
        // If we get auth error, stop trying patterns
        if (res.status === 401 || res.status === 403) {
          return { success: false, error: `Authentication failed: ${data.error?.message || data.message || JSON.stringify(data)}` };
        }
  
        // Non-OK, non-auth HTTP response. Extract a human-readable message.
        const httpMessage = data?.error?.message || data?.error || data?.message || JSON.stringify(data);
  
        // Clearly-terminal client errors are not fixed by trying another guessed
        // endpoint against the same host, so short-circuit (mirrors 401/403).
        if (res.status === 400 || res.status === 422 || res.status === 429) {
          return { success: false, error: `${providerName} returned HTTP ${res.status}: ${httpMessage}`, raw: { status: res.status, headers: Object.fromEntries(res.headers) } };
        }
  
        // Otherwise remember this HTTP error and keep probing. If nothing
        // succeeds, we surface the most-informative status instead of masking it
        // as a generic connection failure.
        if (!probe.httpError || res.status >= 500) {
          probe.httpError = { status: res.status, error: httpMessage };
        }
      } catch (err) {
        // A blocked target is a hard failure — do not walk the remaining patterns
        // against the same (internal) host, which would leak timing information.
        if (err instanceof SsrfBlockedError) {
          return {
            success: false,
            error: `Blocked request to ${providerName} by SSRF protection: ${err.reason}`,
          };
        }
        continue; // Try next pattern
      }
    }
    return null;
  };

  // Deterministic guesses first: free, and right for the common providers.
  const guessed = await attempt(guessApiPatterns(providerName, action, params));
  if (guessed) return guessed;

  // They did not answer: ask the model for real endpoint shapes, validate them
  // strictly, and probe those under the same SSRF guard.
  const discovered = await attempt(await aiDiscoverApiPatterns(instance, action, params, baseUrl));
  if (discovered) return discovered;

  // If any pattern produced a real HTTP-level error, surface it rather than
  // masking it as a generic connection/auto-discovery failure.
  if (probe.httpError) {
    return {
      success: false,
      error: `${providerName} returned HTTP ${probe.httpError.status}: ${probe.httpError.error}`,
      raw: { status: probe.httpError.status },
    };
  }

  return {
    success: false,
    error: `Could not connect to ${providerName}. No built-in handler available and AI auto-discovery failed. Try specifying the exact API endpoint in the provider config.`
  };
}

/** One endpoint the model may propose. Nothing else survives validation. */
const AiEndpointSchema = z.object({
  path: z.string().min(1).max(200).regex(/^\/[A-Za-z0-9\-._~/:@%+]*$/, 'path must be a relative URL path'),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  query: z.record(z.string(), z.string()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
});
const AiDiscoverySchema = z.object({ endpoints: z.array(AiEndpointSchema).max(3) });

/**
 * Turn the model's answer into request patterns (#4691).
 *
 * Pure and exported so the validation is pinned: only a relative path, a known
 * method and string query values survive. Headers and the auth scheme are NOT
 * taken from the model — the connector sets them, so a prompt injection cannot
 * point the stored API key at another host.
 */
export function aiPatternsFromAnswer(raw: string, baseUrl: string): ApiPattern[] {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [];
  }
  const answer = AiDiscoverySchema.safeParse(parsed);
  if (!answer.success) return [];
  const root = baseUrl.replace(/\/+$/, '');
  return answer.data.endpoints.map((endpoint) => {
    const query = endpoint.query ? new URLSearchParams(endpoint.query).toString() : '';
    return {
      url: `${root}${endpoint.path}${query ? `?${query}` : ''}`,
      method: endpoint.method,
      headers: {},
      body: endpoint.body ?? {},
      authType: 'bearer',
    };
  });
}

/**
 * The AI half of the discovery (#4691). It runs only after every deterministic
 * pattern failed, and every failure here is silent: AI is not load-bearing and
 * the caller keeps its existing error message.
 */
async function aiDiscoverApiPatterns(
  instance: IntegrationInstance,
  action: string,
  params: Record<string, unknown>,
  baseUrl: string,
): Promise<ApiPattern[]> {
  try {
    const response = await chat({
      tenantId: instance.tenantId,
      userId: null,
      // The closest action in the allowed ai_activity vocabulary (0102).
      action: 'insights',
      system: 'You map an integration action onto concrete REST endpoints. Answer ONLY with the requested JSON.',
      messages: [{
        role: 'user',
        content: [
          `PROVIDER: ${instance.providerId}`,
          `BASE URL: ${baseUrl}`,
          `ACTION: ${action}`,
          `PARAMETERS: ${JSON.stringify(params).slice(0, 1500)}`,
          '',
          'Return at most 3 candidate endpoints, most likely first:',
          '{"endpoints":[{"path":"/relative/path","method":"GET","query":{"k":"v"},"body":{"k":"v"}}]}',
          'Rules: path starts with / and carries no query or fragment; use only the parameters above;',
          'never include headers, authorization or a host; no explanation.',
        ].join('\n'),
      }],
      max_tokens: 500,
      temperature: 0,
      entityType: 'integration',
      entityId: instance.id,
      metadata: { discovery: true },
    });
    return aiPatternsFromAnswer(response.text, baseUrl);
  } catch (err) {
    logger.warn('[integrations] AI API discovery failed', {
      provider: instance.providerId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

function guessBaseUrl(providerId: string): string {
  const domains: Record<string, string> = {
    stripe: 'https://api.stripe.com/v1',
    github: 'https://api.github.com',
    gitlab: 'https://gitlab.com/api/v4',
    hubspot: 'https://api.hubapi.com',
    salesforce: 'https://your-instance.salesforce.com/services/data/v58.0',
    mailchimp: 'https://us1.api.mailchimp.com/3.0',
    twilio: 'https://api.twilio.com/2010-04-01',
    discord: 'https://discord.com/api',
    notion: 'https://api.notion.com/v1',
    asana: 'https://app.asana.com/api/1.0',
    trello: 'https://api.trello.com/1',
    bitbucket: 'https://api.bitbucket.org/2.0',
    google: 'https://www.googleapis.com',
    caldav: 'https://your-server.com',
  };

  for (const [key, url] of Object.entries(domains)) {
    if (providerId.toLowerCase().includes(key)) return url;
  }

  return `https://api.${providerId.toLowerCase().replace(/\s+/g, '')}.com/v1`;
}

function guessApiPatterns(
  providerId: string,
  action: string,
  params: Record<string, unknown>
): ApiPattern[] {
  const patterns: ApiPattern[] = [];

  const id = providerId.toLowerCase();

  // Email sending patterns
  if (action === 'send_email') {
    patterns.push(
      { url: `${guessBaseUrl(id)}/mail/send`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/send`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/messages`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
    );
  }

  // Message sending patterns
  if (action === 'send_message') {
    patterns.push(
      { url: `${guessBaseUrl(id)}/chat.postMessage`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/messages`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/send`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
    );
  }

  // Contact/CRM patterns
  if (action === 'create_contact' || action === 'add_contact') {
    patterns.push(
      { url: `${guessBaseUrl(id)}/contacts`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/crm/contacts`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/contacts.json`, method: 'POST', headers: {}, body: params, authType: 'bearer' },
    );
  }

  // List patterns (generic GET)
  if (action === 'list' || action === 'get') {
    const endpoint = params['resource'] || '';
    patterns.push(
      { url: `${guessBaseUrl(id)}/${endpoint}`, method: 'GET', headers: {}, body: null, authType: 'bearer' },
      { url: `${guessBaseUrl(id)}/${endpoint}.json`, method: 'GET', headers: {}, body: null, authType: 'bearer' },
    );
  }

  // Generic POST
  if (action === 'create' || action === 'post') {
    patterns.push(
      { url: `${guessBaseUrl(id)}/${params['resource'] || ''}`, method: 'POST', headers: {}, body: params['data'] || params, authType: 'bearer' },
    );
  }

  // Generic fallback — try a GET to the base URL to check connectivity
  patterns.push(
    { url: guessBaseUrl(id), method: 'GET', headers: {}, body: null, authType: 'bearer' },
    { url: `${guessBaseUrl(id)}/ping`, method: 'GET', headers: {}, body: null, authType: 'bearer' },
    { url: `${guessBaseUrl(id)}/health`, method: 'GET', headers: {}, body: null, authType: 'bearer' },
  );

  return patterns;
}
