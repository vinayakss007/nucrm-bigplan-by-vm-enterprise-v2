/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4691 — AI-assisted API discovery in the plugin engine.
 *
 * The legacy connector used to guess URL patterns only. After the guesses fail
 * it now asks the model for endpoint shapes, and this suite pins the strict
 * half: what the model returns is untrusted, so only a relative path, a known
 * method and string query values survive; headers/auth are never the model's.
 */
import { describe, it, expect } from 'vitest';
import { aiPatternsFromAnswer } from '@/lib/integrations/ai-connector';

const BASE = 'https://api.example.com/v1';

describe('#4691 AI API discovery proposes validated request patterns', () => {
  it('joins the base URL, path and query, and keeps the body', () => {
    const patterns = aiPatternsFromAnswer(JSON.stringify({
      endpoints: [
        { path: '/users', method: 'GET', query: { limit: '10' } },
        { path: '/users', method: 'POST', body: { name: 'x' } },
      ],
    }), `${BASE}/`);

    expect(patterns).toEqual([
      { url: 'https://api.example.com/v1/users?limit=10', method: 'GET', headers: {}, body: {}, authType: 'bearer' },
      { url: 'https://api.example.com/v1/users', method: 'POST', headers: {}, body: { name: 'x' }, authType: 'bearer' },
    ]);
  });

  it('reads the JSON out of a fenced or chatty answer', () => {
    expect(aiPatternsFromAnswer('```json\n{"endpoints":[{"path":"/a","method":"GET"}]}\n```', BASE)).toHaveLength(1);
    expect(aiPatternsFromAnswer('Sure! {"endpoints":[{"path":"/a","method":"GET"}]} Hope it helps', BASE)).toHaveLength(1);
  });

  it('refuses a method the connector does not use', () => {
    expect(aiPatternsFromAnswer('{"endpoints":[{"path":"/a","method":"HEAD"}]}', BASE)).toEqual([]);
  });

  it('refuses an absolute URL, a query in the path, or anything with spaces', () => {
    for (const path of ['https://evil.example/x', '/a?b=c', '/a b', 'relative']) {
      expect(aiPatternsFromAnswer(JSON.stringify({ endpoints: [{ path, method: 'GET' }] }), BASE), path).toEqual([]);
    }
  });

  it('never takes headers or an auth scheme from the model', () => {
    const [pattern] = aiPatternsFromAnswer(
      '{"endpoints":[{"path":"/a","method":"GET","headers":{"Authorization":"Bearer stolen"},"authType":"basic"}]}',
      BASE,
    );
    expect(pattern?.headers).toEqual({});
    expect(pattern?.authType).toBe('bearer');
  });

  it('caps the proposal at three endpoints', () => {
    const endpoints = Array.from({ length: 4 }, (_, i) => ({ path: `/e${i}`, method: 'GET' }));
    expect(aiPatternsFromAnswer(JSON.stringify({ endpoints }), BASE)).toEqual([]);
  });

  it('answers nothing for prose or a malformed payload', () => {
    expect(aiPatternsFromAnswer('sorry, cannot process', BASE)).toEqual([]);
    expect(aiPatternsFromAnswer('{"endpoints": "nope"}', BASE)).toEqual([]);
  });
});
