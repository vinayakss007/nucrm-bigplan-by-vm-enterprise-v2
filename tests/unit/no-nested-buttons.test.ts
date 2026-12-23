/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * No <button> inside a <button>.
 *
 * Nested buttons are invalid HTML: the parser may reparent the inner one, and
 * a screen reader or keyboard user can land on a control that no longer does
 * what it says. The role editors had an expandable header button wrapping the
 * "All"/"None" buttons.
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

function tagOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(sf);
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(sf);
  return null;
}

describe('JSX buttons', () => {
  it('are never nested inside another button', () => {
    const offenders: string[] = [];
    for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node, inButton: boolean) => {
        const tag = tagOf(node, sf);
        if (tag === 'button' && inButton) {
          offenders.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`);
        }
        const next = inButton || tag === 'button';
        ts.forEachChild(node, (child) => visit(child, next));
      };
      visit(sf, false);
    }
    expect(offenders).toEqual([]);
  });
});
