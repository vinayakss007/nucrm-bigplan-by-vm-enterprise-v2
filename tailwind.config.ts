import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';

/**
 * App brand colour. One-line revert: set to 'violet' to restore the previous
 * violet `--primary`/`--ring`/`--accent` tokens and Tailwind's stock violet scale.
 *
 * 'copper' follows the marketing site (app/(marketing)/marketing.css: #cf8152,
 * #b96942). The brand tokens below are emitted as CSS variables by the plugin at
 * the bottom of this file, so app/globals.css does not define them.
 */
export const BRAND = 'copper' as 'copper' | 'violet';

/** HSL triplets `[h, s%, l%]`. Contrast ratios are asserted in tests/unit/app-visual-refresh-audit.test.ts. */
type Hsl = readonly [number, number, number];

/**
 * Copper replacement for Tailwind's `violet-*` scale, so the ~1,550 hard-coded
 * violet classes follow the brand. Each step's luminance tracks stock violet's,
 * so existing pairings keep their contrast: 600 takes white text at 5.1:1
 * (violet-600: 5.7:1) and 400 reads at 7.0:1 on the dark background.
 * 400 is close to the marketing #cf8152 and 600 to its deeper #b96942.
 */
export const COPPER_SCALE = {
  50: [30, 70, 97],
  100: [28, 70, 93],
  200: [26, 66, 85],
  300: [24, 62, 73],
  400: [23, 57, 61],
  500: [22, 56, 48],
  600: [21, 58, 42],
  700: [20, 60, 35],
  800: [19, 56, 28],
  900: [18, 52, 22],
  950: [17, 50, 13],
} as const satisfies Record<number, Hsl>;

type BrandTokens = Record<'primary' | 'primary-foreground' | 'ring' | 'accent' | 'accent-foreground', Hsl>;

export const BRAND_TOKENS: Record<typeof BRAND, { light: BrandTokens; dark: BrandTokens }> = {
  copper: {
    // Light: copper-600 takes white text (5.1:1); dark: copper-400 is too light for
    // white (2.7:1), so the dark theme puts a dark ink on it instead.
    light: {
      primary: COPPER_SCALE[600],
      'primary-foreground': [0, 0, 100],
      ring: COPPER_SCALE[600],
      accent: [28, 70, 95],
      'accent-foreground': COPPER_SCALE[700],
    },
    dark: {
      primary: COPPER_SCALE[400],
      'primary-foreground': [20, 45, 9],
      ring: COPPER_SCALE[400],
      accent: [22, 28, 16],
      'accent-foreground': COPPER_SCALE[300],
    },
  },
  // The values app/globals.css used before the copper switch.
  violet: {
    light: {
      primary: [250, 84, 54],
      'primary-foreground': [0, 0, 100],
      ring: [250, 84, 54],
      accent: [250, 60, 96],
      'accent-foreground': [250, 84, 40],
    },
    dark: {
      primary: [252, 87, 67],
      'primary-foreground': [0, 0, 100],
      ring: [252, 87, 67],
      accent: [250, 35, 16],
      'accent-foreground': [252, 87, 74],
    },
  },
};

export function hslToHex([h, s, l]: Hsl): string {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

const cssVars = (tokens: BrandTokens) =>
  Object.fromEntries(Object.entries(tokens).map(([name, [h, s, l]]) => [`--${name}`, `${h} ${s}% ${l}%`]));

const brandScale: Record<string, Record<string, string>> = BRAND === 'copper'
  ? { violet: Object.fromEntries(Object.entries(COPPER_SCALE).map(([step, hsl]) => [step, hslToHex(hsl)])) }
  : {};

const status = (name: string) => ({
  DEFAULT: `hsl(var(--${name}))`,
  foreground: `hsl(var(--${name}-foreground))`,
  soft: `hsl(var(--${name}-soft))`,
});

const config: Config = {
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'monospace'],
      },
      colors: {
        ...brandScale,
        // Status colours (values in app/globals.css). Warning is a yellow-amber,
        // kept well away from the copper brand hue.
        success: status('success'),
        warning: status('warning'),
        info: status('info'),
        danger: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
      },
      boxShadow: {
        card: 'var(--card-shadow)',
        'card-hover': 'var(--card-shadow-hover)',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'scale-in': {
          '0%': { opacity: '0', transform: 'scale(0.95)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        'slide-in-from-left': {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        gradient: {
          '0%, 100%': { backgroundPosition: '0% 50%' },
          '50%': { backgroundPosition: '100% 50%' },
        },
        'stagger-fade': {
          '0%': { opacity: '0', transform: 'translateY(4px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.3s ease-out',
        'fade-in-up': 'fade-in-up 0.3s ease-out',
        'scale-in': 'scale-in 0.2s ease-out',
        'slide-in-from-left': 'slide-in-from-left 0.3s ease-out',
        shimmer: 'shimmer 2s infinite linear',
        gradient: 'gradient 3s linear infinite',
        'stagger-fade': 'stagger-fade 0.3s ease-out forwards',
      },
    },
  },
  plugins: [
    // Brand tokens for the active BRAND, emitted into the base layer.
    plugin(({ addBase }) => {
      addBase({
        ':root': cssVars(BRAND_TOKENS[BRAND].light),
        '.dark': cssVars(BRAND_TOKENS[BRAND].dark),
      });
    }),
  ],
  darkMode: 'class',
};

export default config;
