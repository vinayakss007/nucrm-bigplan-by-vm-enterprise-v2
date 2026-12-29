import { describe, it, expect } from 'vitest';
import { GatewayError } from '@/lib/ai/gateway';
import { describeGatewayError } from '@/lib/ai/gateway-error-response';

const fail = (attempts: { provider: string; message: string; status?: number }[]) =>
  new GatewayError('all_providers_failed', 'All providers failed: ...', { attempts });

describe('AI gateway errors become clear, safe messages (bring-your-own-key)', () => {
  it('no provider configured: tells the admin where to add their own key', () => {
    const d = describeGatewayError(new GatewayError('no_provider_enabled', 'none'));
    expect(d.status).toBe(503);
    expect(d.error).toMatch(/Settings → AI Providers/);
  });

  it('a rejected key (401/403) says the key was rejected, naming the provider', () => {
    const d = describeGatewayError(fail([{ provider: 'openai', message: '401 Incorrect API key provided: sk-wro****', status: 401 }]));
    expect(d.code).toBe('provider_key_rejected');
    expect(d.error).toMatch(/openai/);
    expect(d.error).toMatch(/rejected the API key/);
  });

  it('never echoes the provider response (which can contain part of the key)', () => {
    const d = describeGatewayError(fail([{ provider: 'openai', message: '401 Incorrect API key provided: sk-secret-abc123', status: 401 }]));
    expect(d.error).not.toMatch(/sk-secret|abc123|Incorrect API key provided/);
  });

  it('rate limit / quota (429) is reported as such', () => {
    expect(describeGatewayError(fail([{ provider: 'groq', message: '429 rate limit', status: 429 }])).code).toBe('provider_rate_limited');
  });

  it('an unreachable base URL is reported as unreachable', () => {
    expect(describeGatewayError(fail([{ provider: 'openai', message: 'fetch failed: ECONNREFUSED 10.0.0.5:443' }])).code).toBe('provider_unreachable');
  });

  it('no stored key for an enabled provider', () => {
    expect(describeGatewayError(fail([{ provider: 'anthropic', message: 'no API key stored' }])).code).toBe('no_key_for_provider');
  });

  it('anything else is a provider error with its status, never "Internal server error"', () => {
    const d = describeGatewayError(fail([{ provider: 'openai', message: '500 upstream', status: 500 }]));
    expect(d.error).not.toMatch(/Internal server error/);
    expect(d.error).toMatch(/HTTP 500/);
  });
});
