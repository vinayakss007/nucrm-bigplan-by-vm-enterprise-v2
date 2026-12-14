import { describe, it, expect } from 'vitest';
import { providerErrorDetail } from '@/lib/ai/provider-error';

describe('providerErrorDetail', () => {
  it('names the endpoint when a provider answers with an HTML page', () => {
    const detail = providerErrorDetail(404, '<!DOCTYPE html><html><body>Not Found</body></html>', 'https://bad.example/v1/chat/completions');
    expect(detail).toContain('HTML page from https://bad.example/v1/chat/completions');
    expect(detail).toContain("check this provider's base_url");
    expect(detail).toContain('404');
  });

  it('keeps the plain shape for a JSON API error', () => {
    const detail = providerErrorDetail(429, '{"error":{"message":"rate limited"}}', 'https://api.example/v1/chat/completions');
    expect(detail).toBe('429 {"error":{"message":"rate limited"}}');
  });

  it('does not claim a URL it was not given', () => {
    expect(providerErrorDetail(502, '<html>bad gateway</html>')).toBe('502 <html>bad gateway</html>');
  });

  it('truncates the body to 200 chars', () => {
    expect(providerErrorDetail(500, 'x'.repeat(500))).toHaveLength(4 + 200);
  });
});
