/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Maintainability audit H2 — the Docker deps stage ran `npm install` with an
 * optional lockfile (`package-lock.json*`), so the image could ship a different
 * dependency tree from the one CI's `npm ci` jobs tested. It now runs `npm ci`
 * with the lockfile required.
 *
 * socket.io and @socket.io/redis-adapter were devDependencies although
 * realtime.ts imports them at runtime. Any bare package the standalone Node
 * processes (realtime.ts, worker.ts) import must be a production dependency,
 * or an `npm ci --omit=dev` image would crash on start.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtinModules } from 'node:module';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

/** Bare package names imported (static or dynamic, value or type) by a source file. */
function bareImports(src: string): string[] {
  const names = new Set<string>();
  const re = /(?:from\s+|import\s*\(\s*|require\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    const spec = m[1]!;
    if (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('node:')) continue;
    const parts = spec.split('/');
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
    if (builtinModules.includes(name)) continue;
    names.add(name);
  }
  return [...names];
}

describe('Docker deps stage installs the lockfile exactly', () => {
  const dockerfile = read('Dockerfile');
  const depsStage = dockerfile.slice(dockerfile.indexOf('AS deps'), dockerfile.indexOf('AS builder'));

  it('copies package-lock.json without an optional glob', () => {
    expect(depsStage).toMatch(/^COPY package\.json package-lock\.json \.\/$/m);
    expect(depsStage).not.toContain('package-lock.json*');
  });

  it('uses `npm ci`, never `npm install`', () => {
    expect(depsStage).toMatch(/^RUN npm ci\b/m);
    const instructions = dockerfile.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    expect(instructions.filter((l) => /\bnpm install\b/.test(l))).toEqual([]);
  });
});

describe('runtime imports of standalone processes are production dependencies', () => {
  for (const file of ['realtime.ts', 'worker.ts']) {
    it(`${file}: every bare import is in dependencies`, () => {
      const imports = bareImports(read(file));
      expect(imports.length).toBeGreaterThan(0);
      const missing = imports.filter((name) => !(name in pkg.dependencies));
      expect(missing).toEqual([]);
    });
  }

  it('socket.io and @socket.io/redis-adapter are not devDependencies', () => {
    expect(pkg.dependencies['socket.io']).toBeDefined();
    expect(pkg.dependencies['@socket.io/redis-adapter']).toBeDefined();
    expect(pkg.devDependencies['socket.io']).toBeUndefined();
    expect(pkg.devDependencies['@socket.io/redis-adapter']).toBeUndefined();
  });

  it('the lockfile agrees: socket.io is not marked dev-only', () => {
    const lock = JSON.parse(read('package-lock.json')) as {
      packages: Record<string, { dev?: boolean }>;
    };
    expect(lock.packages['node_modules/socket.io']?.dev).toBeUndefined();
    expect(lock.packages['node_modules/@socket.io/redis-adapter']?.dev).toBeUndefined();
    expect(lock.packages['']).toMatchObject({ dependencies: { 'socket.io': pkg.dependencies['socket.io'] } });
  });
});
