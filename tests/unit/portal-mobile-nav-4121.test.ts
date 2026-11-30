import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/** #4121 — portal navigation must be reachable below the sm breakpoint. */
describe('portal mobile navigation', () => {
  const source = readFileSync('components/portal/portal-header.tsx', 'utf8');

  it('renders a labelled toggle for small screens', () => {
    expect(source).toContain('aria-label="Open navigation"');
    expect(source).toContain('aria-expanded={mobileOpen}');
    expect(source).toContain('aria-controls="portal-mobile-nav"');
    expect(source).toContain('sm:hidden');
  });

  it('drawers the same navLinks list with a backdrop', () => {
    expect(source).toContain('id="portal-mobile-nav"');
    expect(source).toContain('aria-label="Portal navigation"');
    expect(source).toContain('aria-label="Close navigation"');
    expect(source).toContain('navLinks.map((link, index)');
  });

  it('closes on route change and on Escape, restoring focus', () => {
    expect(source).toContain('setMobileOpen(false);\n  }, [pathname]);');
    expect(source).toContain("e.key === 'Escape'");
    expect(source).toContain('mobileToggleRef.current?.focus()');
    expect(source).toContain('firstLinkRef.current?.focus()');
  });
});
