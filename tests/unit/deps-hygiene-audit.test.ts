/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Maintainability audit M2/L4 — dependencies nothing imports were still
 * installed, updated and audited: pg-boss (its adapter went in #3411), nine
 * @radix-ui packages, a direct dompurify (only isomorphic-dompurify is
 * imported; it brings dompurify itself), ts-node and tsconfig-paths (tsx runs
 * every script), plus three deprecated @types stubs whose packages ship their
 * own types. pnpm-workspace.yaml held only pnpm's unedited placeholders.
 *
 * Guards both directions: the packages stay out of package.json and the
 * lockfile, and no source file starts importing one without re-adding it.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const REMOVED = [
  'pg-boss',
  'dompurify',
  'ts-node',
  'tsconfig-paths',
  '@types/bcryptjs',
  '@types/dompurify',
  '@types/uuid',
  ...['accordion', 'avatar', 'label', 'popover', 'scroll-area', 'select', 'separator', 'tabs', 'tooltip'].map(
    (n) => `@radix-ui/react-${n}`,
  ),
];

const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};
const lock = JSON.parse(read('package-lock.json')) as {
  packages: Record<string, { version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(c|m)?(t|j)sx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('unused dependencies stay removed', () => {
  it.each(REMOVED)('%s is not a direct dependency', (name) => {
    expect(pkg.dependencies[name]).toBeUndefined();
    expect(pkg.devDependencies[name]).toBeUndefined();
    expect(lock.packages['']?.dependencies?.[name]).toBeUndefined();
    expect(lock.packages['']?.devDependencies?.[name]).toBeUndefined();
  });

  it('no runtime or script source imports a removed package', () => {
    const files = ['app', 'lib', 'components', 'hooks', 'scripts']
      .flatMap((d) => sourceFiles(join(ROOT, d)))
      .concat(['worker.ts', 'realtime.ts'].map((f) => join(ROOT, f)));
    const hits: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const name of REMOVED) {
        const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
        const re = new RegExp(`(?:from\\s+|import\\s*\\(\\s*|require\\(\\s*|^\\s*import\\s+)['"]${esc}(?:/[^'"]*)?['"]`, 'm');
        if (re.test(src)) hits.push(`${f.slice(ROOT.length + 1)} -> ${name}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('dompurify still resolves through isomorphic-dompurify', () => {
    expect(pkg.dependencies['isomorphic-dompurify']).toBeDefined();
    expect(lock.packages['node_modules/isomorphic-dompurify']?.dependencies?.dompurify).toBeDefined();
    expect(lock.packages['node_modules/dompurify']?.version).toBeDefined();
  });

  it('pnpm-workspace.yaml is gone (npm is the only package manager)', () => {
    expect(existsSync(join(ROOT, 'pnpm-workspace.yaml'))).toBe(false);
  });
});

describe('GHSA-p9q2-3w37-w9wr (minimatch 11.0.0-11.0.24 compile-time CPU DoS)', () => {
  it('every locked minimatch 11.x is 11.0.25 or later', () => {
    const v11 = Object.entries(lock.packages)
      .filter(([p, e]) => p.endsWith('node_modules/minimatch') && e.version?.startsWith('11.'))
      .map(([p, e]) => ({ p, patch: Number(e.version!.split('.')[2]), minor: Number(e.version!.split('.')[1]) }));
    expect(v11.length).toBeGreaterThan(0);
    expect(v11.filter(({ minor, patch }) => minor === 0 && patch < 25).map(({ p }) => p)).toEqual([]);
  });
});
