import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * #4207: the "where next" cards on /features used to wrap a second <a>
 * (TextLink) inside the outer card <Link>. Invalid nesting makes the browser
 * rebuild the DOM and produces a production-only React #418 hydration error.
 */
const source = readFileSync('app/(marketing)/features/page.tsx', 'utf-8');

describe('/features nested anchors (#4207)', () => {
  it('renders one interactive element per "where next" card', () => {
    const start = source.indexOf('{/* where next */}');
    const end = source.indexOf('<CtaBand />', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = source.slice(start, end);

    // Three cards are produced by one mapped <Link>; TextLink rendered a
    // second <a> inside it, which is invalid nesting.
    expect(block.match(/<Link\b/g)).toHaveLength(1);
    expect(block).not.toContain('<TextLink');
    expect(block).toContain('Open');
  });
});
