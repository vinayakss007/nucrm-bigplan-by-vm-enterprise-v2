/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Every `target="_blank"` opener carries `rel="noopener noreferrer"`.
 *
 * Without it the opened page can reach back through `window.opener` (reverse
 * tabnabbing) and the Referer leaks the current URL. Modern browsers imply
 * noopener, but the explicit rel is the contract that survives older embeds
 * and is what the codebase already uses everywhere else.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();

function* tsxFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) yield* tsxFiles(rel);
    else if (entry.name.endsWith('.tsx')) yield rel;
  }
}

describe('external links', () => {
  it('never open a new tab without noopener/noreferrer', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      // One JSX opening tag at a time: [^>] cannot cross the tag's own `>`.
      for (const match of src.matchAll(/<[A-Za-z][A-Za-z0-9.]*[^>]*target="_blank"[^>]*>/g)) {
        checked++;
        if (!/\brel=/.test(match[0])) {
          const line = src.slice(0, match.index).split('\n').length;
          offenders.push(`${relative(ROOT, join(ROOT, file))}:${line}`);
        }
      }
    }
    expect(checked, 'the scan found no target=_blank tags at all').toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
