import { describe, expect, it } from 'vitest';

import { issueBody, issueTitle } from '@/lib/errors/github-issue';

const BASE_INPUT = {
  message: 'Failed query: select from deals',
  level: 'error' as const,
  context: 'GET /api/tenant/deals',
  requestId: 'req-1',
};

describe('automated error publication scrubbing', () => {
  it('scrubs sensitive values from every published section, not only metadata', () => {
    const input = {
      ...BASE_INPUT,
      message: 'Could not find person@example.com; fetch /api/users?token=message-secret&tab=profile; password=hunter2; Authorization: Bearer secret-token',
      context: 'GET /api/users?token=context-secret&tab=profile',
      requestUrl: '/api/users?email=person%40example.com&token=url-secret&tab=profile#access_token=fragment-secret&stage=callback',
      stack: 'Error: failed /api/users?token=stack-secret&tab=profile\n  at lookup (user.ts:1:1)',
      errorCauses: [{ code: '42501', message: 'failed password=cause-secret /api/x?token=cause-query-secret&tab=profile', constraint: 'tenant_isolation' }],
      metadata: { safe: 'ok', token: 'metadata-secret', nested: { email: 'person@example.com' } },
    };
    const body = issueBody(input, 'abc123');
    const title = issueTitle(input);

    for (const rendered of [body, title]) {
      expect(rendered).not.toContain('person@example.com');
      expect(rendered).not.toContain('person%40example.com');
      expect(rendered).not.toContain('message-secret');
      expect(rendered).not.toContain('context-secret');
      expect(rendered).not.toContain('url-secret');
      expect(rendered).not.toContain('fragment-secret');
      expect(rendered).not.toContain('stack-secret');
      expect(rendered).not.toContain('hunter2');
      expect(rendered).not.toContain('secret-token');
    }
  });

  it('preserves harmless query and fragment diagnostics while removing sensitive values', () => {
    const rendered = issueBody({
      ...BASE_INPUT,
      message: 'Could not fetch /api/users?token=message-secret&tab=profile',
      context: 'GET /api/users?token=context-secret&tab=profile',
      requestUrl: '/oauth/callback?tab=profile&token=url-secret#access_token=fragment-secret&stage=callback',
      stack: 'Error: failed /api/users?token=stack-secret&tab=profile\n  at lookup (user.ts:1:1)',
    }, 'abc123');

    expect(rendered).toContain('tab=profile');
    expect(rendered).toContain('stage=callback');
    expect(rendered).toContain('user.ts:1:1');
    expect(rendered).not.toContain('message-secret');
    expect(rendered).not.toContain('context-secret');
    expect(rendered).not.toContain('url-secret');
    expect(rendered).not.toContain('fragment-secret');
    expect(rendered).not.toContain('stack-secret');
  });

  it('scrubs inline sensitive assignments and bearer credentials', () => {
    const rendered = issueBody({
      ...BASE_INPUT,
      message: 'Request failed Authorization: Bearer secret-token password=hunter2 api_key=sk-test',
    }, 'abc123');

    expect(rendered).not.toContain('secret-token');
    expect(rendered).not.toContain('hunter2');
    expect(rendered).not.toContain('sk-test');
    expect(rendered).toContain('[redacted]');
  });

  it('scrubs sensitive query parameters in non-URL context fields', () => {
    const rendered = issueBody({
      ...BASE_INPUT,
      fullContext: undefined,
      context: 'GET /api/users?token=full-context-secret&tab=profile',
    } as typeof BASE_INPUT & { fullContext?: unknown }, 'abc123');

    expect(rendered).not.toContain('full-context-secret');
    expect(rendered).toContain('tab=profile');
  });
});
