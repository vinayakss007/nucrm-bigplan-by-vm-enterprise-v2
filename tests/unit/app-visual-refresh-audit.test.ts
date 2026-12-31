/**
 * App visual refresh (UX audit, plan item 2 + brand colour).
 *
 * Contrast is computed here from the HSL values in app/globals.css and
 * tailwind.config.ts (WCAG 2.x relative luminance), so a later token edit that
 * breaks AA fails this test instead of shipping.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import config, { BRAND, BRAND_TOKENS, COPPER_SCALE, hslToHex } from '../../tailwind.config';

type Hsl = readonly [number, number, number];

const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
}
const root = block('  :root');
const dark = block('  .dark');

function token(src: string, name: string): Hsl {
  const m = src.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%;`));
  expect(m, `--${name}`).not.toBeNull();
  return [Number(m![1]), Number(m![2]), Number(m![3])];
}

function rgb([h, s, l]: Hsl): [number, number, number] {
  const hex = hslToHex([h, s, l]);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}
function luminance(c: Hsl): number {
  const [r, g, b] = rgb(c).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Hsl, b: Hsl): number {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
}
/** OKLCH hue in degrees, for "is warning distinguishable from copper". */
function oklchHue(c: Hsl): number {
  const [r, g, b] = rgb(c).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
}

const WHITE: Hsl = [0, 0, 100];
const AA = 4.5;

type Rgb = [number, number, number];
/** Alpha-composite fg over bg (what an opacity variant renders as). */
function mix(fg: Rgb, bg: Rgb, a: number): Rgb {
  return fg.map((v, i) => a * v + (1 - a) * bg[i]!) as Rgb;
}
function rgbContrast(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, b2] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b2!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('muted-foreground is a readable secondary grey (AA on every surface)', () => {
  for (const [theme, src] of [['light', root], ['dark', dark]] as const) {
    const muted = token(src, 'muted-foreground');
    for (const surface of ['background', 'card', 'muted', 'secondary']) {
      it(`${theme}: muted-foreground on ${surface} >= 4.5:1`, () => {
        expect(contrast(muted, token(src, surface))).toBeGreaterThanOrEqual(AA);
      });
    }
    // #4393 E2E (axe) failed on `text-muted-foreground/80` over a hovered
    // `hover:bg-accent/30` table row. Text now uses the solid token (#5343);
    // it must stay AA on that hovered row too.
    it(`${theme}: solid muted-foreground on a hovered accent/30 row >= 4.5:1`, () => {
      const row = mix(rgb(BRAND_TOKENS[BRAND][theme].accent), rgb(token(src, 'card')), 0.3);
      expect(rgbContrast(rgb(muted), row)).toBeGreaterThanOrEqual(AA);
    });
    // The only opacity variant left at /70 or above is the settings "Default"
    // status icon (non-text, WCAG 1.4.11 asks 3:1).
    it(`${theme}: muted-foreground/70 status icon on card >= 3:1 (non-text)`, () => {
      const card = rgb(token(src, 'card'));
      expect(rgbContrast(mix(rgb(muted), card, 0.7), card)).toBeGreaterThanOrEqual(3);
    });
    it(`${theme}: is visibly lighter than the foreground (hierarchy)`, () => {
      const fg = token(src, 'foreground');
      const bg = token(src, 'background');
      // The old near-black 23% gave ~1.5; 36% (light) and 68% (dark) give more.
      expect(contrast(fg, bg) / contrast(muted, bg)).toBeGreaterThan(1.6);
    });
  }

  it('keeps the owner-chosen 125% root font size', () => {
    expect(css).toContain('html { font-size: 125%; }');
  });
});

describe('body weight 400, labels and controls keep 500', () => {
  it('body is 400 and no element rule forces 500 on span/div', () => {
    expect(css).toMatch(/body \{[^}]*font-weight: 400;/);
    expect(css).not.toMatch(/p, span, div, li, td, th \{[^}]*font-weight/);
    expect(css).toContain('label, button, th, legend { font-weight: 500; }');
  });
  it('headings keep explicit weights', () => {
    for (const h of ['h1', 'h2']) expect(css).toMatch(new RegExp(`${h} \\{ @apply [^}]*font-extrabold`));
    for (const h of ['h3', 'h4', 'h5']) expect(css).toMatch(new RegExp(`${h} \\{ @apply [^}]*font-bold`));
  });
});

describe('cards have a visible resting state', () => {
  it('.admin-card has a 1px border and the soft shadow', () => {
    const card = css.slice(css.indexOf('  .admin-card {'), css.indexOf('}', css.indexOf('  .admin-card {')));
    expect(card).toContain('border border-border');
    expect(card).toContain('box-shadow: var(--card-shadow)');
    expect(root).toContain('--card-shadow: 0 1px 2px rgb(0 0 0 / 0.04), 0 1px 3px rgb(0 0 0 / 0.06);');
  });
  it('dark cards are lighter than the background', () => {
    expect(token(dark, 'card')[2]).toBeGreaterThan(token(dark, 'background')[2]);
  });
  it('hover lift applies only to interactive cards and is disabled for reduced motion', () => {
    expect(css).toContain('a.admin-card:hover');
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*\.admin-card:hover \{ transform: none !important; \}/);
    expect(css).toContain('html[data-reduce-motion="true"] .admin-card:hover { transform: none !important; }');
  });
});

describe('brand tokens', () => {
  it('ships copper, with violet one flag away', () => {
    expect(BRAND).toBe('copper');
    expect(Object.keys(BRAND_TOKENS)).toEqual(['copper', 'violet']);
    // globals.css must not shadow the plugin-emitted brand tokens.
    for (const name of ['primary', 'primary-foreground', 'ring', 'accent', 'accent-foreground']) {
      expect(root).not.toMatch(new RegExp(`--${name}:`));
      expect(dark).not.toMatch(new RegExp(`--${name}:`));
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    const t = BRAND_TOKENS.copper[theme];
    const src = theme === 'light' ? root : dark;
    it(`${theme}: primary-foreground on primary >= 4.5:1 (primary buttons)`, () => {
      expect(contrast(t['primary-foreground'], t.primary)).toBeGreaterThanOrEqual(AA);
    });
    it(`${theme}: accent-foreground on accent >= 4.5:1`, () => {
      expect(contrast(t['accent-foreground'], t.accent)).toBeGreaterThanOrEqual(AA);
    });
    it(`${theme}: text-primary on background and card >= 4.5:1`, () => {
      expect(contrast(t.primary, token(src, 'background'))).toBeGreaterThanOrEqual(AA);
      expect(contrast(t.primary, token(src, 'card'))).toBeGreaterThanOrEqual(AA);
    });
    it(`${theme}: focus ring on background >= 3:1`, () => {
      expect(contrast(t.ring, token(src, 'background'))).toBeGreaterThanOrEqual(3);
    });
  }

  it('the copper scale replaces violet-* and keeps the common pairings readable', () => {
    const violet = (config.theme?.extend?.colors as Record<string, Record<string, string>>).violet ?? {};
    expect(violet['600']).toBe(hslToHex(COPPER_SCALE[600]));
    expect(Object.keys(violet)).toEqual(['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']);
    const bgDark = token(dark, 'background');
    const pairs: [Hsl, Hsl, string][] = [
      [WHITE, COPPER_SCALE[600], 'text-white on bg-violet-600'],
      [WHITE, COPPER_SCALE[700], 'text-white on bg-violet-700'],
      [COPPER_SCALE[600], WHITE, 'text-violet-600 on white'],
      [COPPER_SCALE[700], COPPER_SCALE[50], 'text-violet-700 on bg-violet-50'],
      [COPPER_SCALE[700], COPPER_SCALE[100], 'text-violet-700 on bg-violet-100'],
      [COPPER_SCALE[400], bgDark, 'dark:text-violet-400 on dark background'],
      [COPPER_SCALE[300], COPPER_SCALE[950], 'dark:text-violet-300 on bg-violet-950'],
    ];
    for (const [fg, bg, label] of pairs) expect(contrast(fg, bg), label).toBeGreaterThanOrEqual(AA);
  });
});

describe('status colours', () => {
  for (const [theme, src] of [['light', root], ['dark', dark]] as const) {
    for (const name of ['success', 'warning', 'info']) {
      it(`${theme}: ${name} text on its soft background and on card >= 4.5:1, solid foreground >= 4.5:1`, () => {
        const c = token(src, name);
        expect(contrast(c, token(src, `${name}-soft`))).toBeGreaterThanOrEqual(AA);
        expect(contrast(c, token(src, 'card'))).toBeGreaterThanOrEqual(AA);
        expect(contrast(token(src, `${name}-foreground`), c)).toBeGreaterThanOrEqual(AA);
      });
    }
    it(`${theme}: warning hue is at least 25 degrees (OKLCH) from the copper primary`, () => {
      const diff = Math.abs(oklchHue(token(src, 'warning')) - oklchHue(BRAND_TOKENS.copper[theme].primary));
      expect(Math.min(diff, 360 - diff)).toBeGreaterThanOrEqual(25);
    });
  }
});

describe('text uses the solid muted-foreground, not /70 or /80 (#5343)', () => {
  // Lighter token values need text at full opacity: /70 and /80 over a hovered
  // row fail AA (the #4393 axe failure). Non-text exceptions, with reason:
  const ALLOWED: Record<string, number> = {
    // STATUS_META.default colours a status icon only (no text in that element).
    'app/tenant/settings/page.tsx': 1,
  };
  function walk(dir: string): string[] {
    return readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(rel);
      return /\.(tsx?|jsx?)$/.test(e.name) ? [rel] : [];
    });
  }
  it('no file in app/, components/ or hooks/ uses text-muted-foreground/70 or /80', () => {
    const found: Record<string, number> = {};
    for (const file of ['app', 'components', 'hooks'].flatMap(walk)) {
      const n = (readFileSync(join(process.cwd(), file), 'utf8').match(/text-muted-foreground\/(70|80)\b/g) ?? []).length;
      if (n) found[file] = n;
    }
    expect(found).toEqual(ALLOWED);
  });
});
