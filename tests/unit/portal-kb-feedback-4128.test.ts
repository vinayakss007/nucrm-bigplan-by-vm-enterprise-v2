import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4128 — portal KB helpfulness must be recorded, not just restyled locally. */
describe('portal KB helpfulness feedback', () => {
  const route = readFileSync('app/api/public/kb/articles/[id]/route.ts', 'utf8');
  const page = readFileSync('app/portal/(protected)/kb/[id]/page.tsx', 'utf8');

  it('has an authenticated, rate-limited feedback endpoint', () => {
    expect(route).toContain('export async function POST(');
    expect(route).toContain("action: 'public-kb-feedback'");
    expect(route).toContain('resolvePortalIdentity(request)');
    expect(route).toContain("action === 'helpful'");
    expect(route).toContain('notHelpful: sql`${kbArticles.notHelpful} + 1`');
  });

  it('keeps votes tenant-scoped to published, live articles', () => {
    expect(route).toContain("eq(kbArticles.status, 'published')");
    expect(route).toContain('isNull(kbArticles.deletedAt)');
    expect(route).toContain('withTenantContext(identity.tenantId');
  });

  it('posts the vote from the portal page and surfaces errors', () => {
    expect(page).toContain('fetchJsonOrThrow(`/api/public/kb/articles/${params.id}`');
    expect(page).toContain("method: 'POST'");
    expect(page).toContain('JSON.stringify({ action })');
    expect(page).toContain('role="alert"');
    expect(page).not.toContain('onClick={() => setHelpful(true)}');
  });
});
