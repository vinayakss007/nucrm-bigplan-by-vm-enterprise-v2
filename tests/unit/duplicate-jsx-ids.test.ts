/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * A literal JSX `id` appears at most once per file.
 *
 * Duplicate ids make `htmlFor`/`aria-labelledby` point at the first element
 * only: the workspace settings page had three controls sharing `gen-field`
 * (logo upload, favicon upload, brand colour), so two of them lost their
 * label. Dynamic ids are out of scope here; this walks literal ones.
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

function* tsxFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) yield* tsxFiles(rel);
    else if (entry.name.endsWith('.tsx')) yield rel;
  }
}

describe('JSX ids', () => {
  it('are not repeated within a file', () => {
    const offenders: string[] = [];
    for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const seen = new Map<string, number>();
      const visit = (node: ts.Node) => {
        if (
          ts.isJsxAttribute(node) &&
          node.name.getText(sf) === 'id' &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        ) {
          const value = node.initializer.text;
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const first = seen.get(value);
          if (first !== undefined) offenders.push(`${file}:${first} and ${line} both id="${value}"`);
          else seen.set(value, line);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});
