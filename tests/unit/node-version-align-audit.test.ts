/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Maintainability audit H1 — every workflow pinned `node-version: "22"` while
 * the Dockerfile shipped Node 26, so a dependency that broke only on 26 passed
 * CI and failed in production. `.nvmrc` is now the single source: workflows
 * read it via `node-version-file`, and the Dockerfile stages use the same major.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const nvmrc = read('.nvmrc').trim();
const nvmrcMajor = Number(nvmrc.split('.')[0]);

/** Minimal check of `engines.node`: a `||` list of `>=a.b.c [<N]` ranges. */
function enginesAllowMajor(range: string, major: number): boolean {
  return range.split('||').some((part) => {
    const floor = />=\s*(\d+)/.exec(part);
    const ceil = /<\s*(\d+)/.exec(part);
    if (!floor) return false;
    return major >= Number(floor[1]) && (!ceil || major < Number(ceil[1]));
  });
}

describe('one Node version for CI and production', () => {
  it('.nvmrc holds a plain major version', () => {
    expect(nvmrc).toMatch(/^\d+$/);
  });

  it('package.json engines admit the .nvmrc major', () => {
    const pkg = JSON.parse(read('package.json')) as { engines: { node: string } };
    expect(enginesAllowMajor(pkg.engines.node, nvmrcMajor)).toBe(true);
  });

  it('every Dockerfile stage uses the .nvmrc major', () => {
    const froms = [...read('Dockerfile').matchAll(/^FROM node:(\d+)[.\d]*-alpine\b/gm)].map((m) => Number(m[1]));
    expect(froms).toHaveLength(3);
    expect(new Set(froms)).toEqual(new Set([nvmrcMajor]));
  });

  const dir = join(ROOT, '.github/workflows');
  const workflows = readdirSync(dir).filter((f) => f.endsWith('.yml'));

  it('no workflow hard-codes node-version', () => {
    const hardCoded = workflows.flatMap((f) =>
      readFileSync(join(dir, f), 'utf8')
        .split('\n')
        .map((l, i) => ({ f, i: i + 1, l }))
        .filter(({ l }) => /^\s*node-version:/.test(l))
        .map(({ f, i }) => `${f}:${i}`),
    );
    expect(hardCoded).toEqual([]);
  });

  it('every setup-node step reads .nvmrc', () => {
    for (const f of workflows) {
      const src = readFileSync(join(dir, f), 'utf8');
      const setups = (src.match(/uses: actions\/setup-node@/g) ?? []).length;
      const fromFile = (src.match(/^\s*node-version-file: \.nvmrc$/gm) ?? []).length;
      expect(fromFile, f).toBe(setups);
    }
  });
});
