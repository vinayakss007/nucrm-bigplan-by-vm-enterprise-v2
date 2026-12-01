import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

// [file, dialog title text, close aria-label, component marker]
const MODALS: [string[], string, string, string][] = [
  [['app', 'tenant', 'tickets', 'page.tsx'], 'New Ticket', 'Close new ticket', 'function TicketCreateModal'],
  [['app', 'tenant', 'calls', 'page.tsx'], 'Edit Call', 'Close edit call', 'function EditCallModal'],
  [['app', 'tenant', 'calls', 'page.tsx'], 'Log Call', 'Close log call', 'function LogCallModal'],
  [['app', 'tenant', 'kb', 'page.tsx'], 'New Article', 'Close new article', 'function CreateArticleModal'],
];

describe('#4103: hand-rolled create modals get dialog semantics, Escape, focus trap and restore', () => {
  it.each(MODALS)('%j has dialog semantics + keyboard behavior', (parts, title, closeAria, marker) => {
    const src = read(...parts);
    const block = src.slice(src.indexOf(marker));
    expect(block).toMatch(/role="dialog"/);
    expect(block).toMatch(/aria-modal="true"/);
    expect(block).toMatch(/aria-labelledby=\{titleId\}/);
    expect(block).toMatch(/useEscapeKey\(close\)/);
    expect(block).toMatch(/useFocusTrap\(dialogRef\)/);
    expect(block).toMatch(/useFocusRestore\(dialogRef\)/);
    expect(block).toMatch(/const close = useCallback\(\(\) => \{ onClose\(\); restoreFocus\(\); \}/);
    expect(block).toMatch(new RegExp(`<h2 id=\\{titleId\\} className="font-semibold">${title}</h2>`));
    expect(block).toMatch(new RegExp(`aria-label="${closeAria}"`));
    // no backdrop relying solely on bare click without the dialog being named
    expect(block).not.toMatch(/onClick=\{onClose\} \/>\s*<div className="relative bg-card[^"]*">/);
  });
});
