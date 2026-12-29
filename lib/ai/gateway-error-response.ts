import { NextResponse } from 'next/server';
import type { GatewayError } from './gateway';

/**
 * One user-facing answer for every AI gateway failure (bring-your-own-key).
 *
 * The routes used to return "Internal server error" for a rejected key, a rate limit or an unreachable
 * base URL, so a customer who pasted a wrong key had no way to know. The provider's raw response body is
 * never included: it can echo part of the key or internal details.
 */
export function describeGatewayError(err: GatewayError): { status: number; code: string; error: string } {
  const attempts = err.attempts ?? [];
  const names = [...new Set(attempts.map((a) => a.provider).concat(err.provider ? [err.provider] : []))].join(', ') || 'your AI provider';
  const statuses = attempts.map((a) => a.status).concat(err.status ? [err.status] : []);
  const msgs = attempts.map((a) => a.message.toLowerCase()).join(' ');
  if (err.code === 'no_provider_enabled') {
    return { status: 503, code: err.code, error: 'AI is not set up for this workspace. An admin can add your own provider key under Settings → AI Providers.' };
  }
  if (err.code === 'no_key_for_provider' || statuses.some((s) => s === 401 || s === 403)) {
    return { status: 502, code: 'provider_key_rejected', error: `Your AI provider (${names}) rejected the API key. Check or replace the key under Settings → AI Providers.` };
  }
  if (msgs.includes('no api key stored')) {
    return { status: 503, code: 'no_key_for_provider', error: `No API key is stored for ${names}. Add one under Settings → AI Providers.` };
  }
  if (statuses.includes(429)) {
    return { status: 503, code: 'provider_rate_limited', error: `Your AI provider (${names}) is rate-limiting this workspace or is out of quota. Try again later or check your provider plan.` };
  }
  if (/fetch failed|econnrefused|enotfound|timeout|aborted|blocked|ssrf/.test(msgs) || err.message.toLowerCase().includes('fetch failed')) {
    return { status: 502, code: 'provider_unreachable', error: `Could not reach your AI provider (${names}). Check the base URL under Settings → AI Providers.` };
  }
  if (err.code === 'invalid_request') {
    return { status: 422, code: err.code, error: `Your AI provider (${names}) refused the request (check the model name under Settings → AI Providers).` };
  }
  return { status: 502, code: err.code, error: `Your AI provider (${names}) returned an error${statuses.length ? ` (HTTP ${statuses[statuses.length - 1]})` : ''}. Try again shortly.` };
}

export function gatewayErrorResponse(err: GatewayError): NextResponse {
  const d = describeGatewayError(err);
  return NextResponse.json({ error: d.error, code: d.code }, { status: d.status });
}
