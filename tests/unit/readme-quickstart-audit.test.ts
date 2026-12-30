/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Maintainability audit M7 — the README Quick Start ran
 * `cp .env.example .env.local` twice, and its hard-coded counts had drifted
 * (462 test files vs ~1,680, 96 npm scripts vs 160, 507 routes vs 568, 227
 * pages vs 243, Next 16.3.6 vs 16.5.3). The counts are replaced by the
 * commands that produce them, so there is nothing left to go stale.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const readme = readFileSync(join(__dirname, '../..', 'README.md'), 'utf8');

function section(heading: string): string {
  const start = readme.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const next = readme.indexOf('\n## ', start + heading.length + 1);
  return readme.slice(start, next === -1 ? undefined : next);
}

describe('README Quick Start', () => {
  const quickStart = section('## Quick Start');
  const block = quickStart.slice(quickStart.indexOf('```bash'), quickStart.indexOf('```', quickStart.indexOf('```bash') + 7));

  it('copies .env.example exactly once, after npm install', () => {
    const copies = block.split('\n').filter((l) => l.trim().startsWith('cp .env.example .env.local'));
    expect(copies).toHaveLength(1);
    expect(block.indexOf('npm install')).toBeLessThan(block.indexOf('cp .env.example'));
  });

  it('cds into the directory it cloned into', () => {
    const dir = /^git clone \S+ (\S+)$/m.exec(block)?.[1];
    expect(dir).toBeDefined();
    expect(block).toMatch(new RegExp(`^cd ${dir}$`, 'm'));
  });
});

describe('README carries no hard-coded counts that drift with every PR', () => {
  it('no heading states a count of tests, scripts, routes, endpoints, pages or components', () => {
    const counted = readme
      .split('\n')
      .filter((l) => /^#{2,4} /.test(l) && !l.startsWith('## Database'))
      .filter((l) => /\(\s*\d+/.test(l));
    expect(counted).toEqual([]);
  });

  it('the repository tree describes test and script directories without counts', () => {
    const treeLines = readme.split('\n').filter((l) => /^[│├└]/.test(l));
    expect(treeLines.length).toBeGreaterThan(0);
    expect(treeLines.filter((l) => /#\s*\d+\s/.test(l))).toEqual([]);
  });

  it('Quick Stats gives a command for every metric instead of a number', () => {
    const rows = section('## Quick Stats')
      .split('\n')
      .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l))
      .slice(1); // header row
    expect(rows.length).toBeGreaterThanOrEqual(8);
    for (const row of rows) {
      const value = row.split(/(?<!\\)\|/)[2]?.trim() ?? '';
      expect(value, row).toMatch(/^`.+`/);
    }
  });
});
