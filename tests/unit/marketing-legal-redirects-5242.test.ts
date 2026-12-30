import { describe, it, expect } from 'vitest';
import nextConfig from '../../next.config.mjs';

describe('#5242 conventional marketing URLs redirect instead of hitting the login wall', () => {
  it('maps /privacy, /terms and /about to their real pages', async () => {
    const rules = await (nextConfig as { redirects: () => Promise<Array<{ source: string; destination: string; permanent: boolean }>> }).redirects();
    const map = Object.fromEntries(rules.map((r) => [r.source, r]));
    expect(map['/privacy']).toMatchObject({ destination: '/legal/privacy', permanent: true });
    expect(map['/terms']).toMatchObject({ destination: '/legal/terms', permanent: true });
    expect(map['/about']).toMatchObject({ destination: '/abetworks', permanent: true });
  });
});
