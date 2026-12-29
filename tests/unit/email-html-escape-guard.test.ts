/**
 * Guard: a name, title or subject interpolated into email HTML must be escaped.
 *
 * Ticket subjects, signup names, workspace names and stage names are typed by
 * people outside the recipient's control (a customer, a stranger signing up).
 * Raw, they became live markup in mail sent from the app's domain: a ticket
 * subject `<a href="https://evil.example">` rendered as a link in the CSAT
 * survey email. Every email builder must wrap these values in escapeHtml() (or
 * sanitizeHTMLServer()). renderEmailLayout() escapes its own `title`, so that
 * argument is exempt.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml } from '@/lib/email/escape-html';

const ROOT = join(__dirname, '..', '..');
const RISKY = /\b(fullName|firstName|lastName|ownerName|tenantName|hostName|guestName|name|title|subject|ticketSubject|planName)\b/;
const SAFE_CALL = /^(escapeHtml|sanitizeHTMLServer|safe[A-Z]\w*|encodeURIComponent)\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e.startsWith('.')) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const file of [...walk(join(ROOT, 'app', 'api')), ...walk(join(ROOT, 'lib'))]) {
    const src = readFileSync(file, 'utf8');
    if (!/sendEmail\(|renderEmailLayout\(/.test(src)) continue;
    src.split('\n').forEach((raw, i) => {
      if (!/<[a-zA-Z/]/.test(raw) || /^\s*(\/\/|\*)/.test(raw) || /\bsubject:/.test(raw) || /\bsql(<|`)/.test(raw)) return;
      const line = raw.replace(/\btitle:\s*`[^`]*`/g, ''); // renderEmailLayout escapes `title` itself
      for (const m of line.matchAll(/\$\{([^{}]+)\}/g)) {
        const expr = m[1]!.trim();
        if (SAFE_CALL.test(expr) || !RISKY.test(expr)) continue;
        // a bare identifier that this file assigned from escapeHtml(...) is already safe
        if (/^\w+$/.test(expr) && new RegExp(`\\b${expr}\\s*=\\s*(escapeHtml|sanitizeHTMLServer)\\(`).test(src)) continue;
        found.push(`${file.slice(ROOT.length + 1)}:${i + 1}  \${${expr}}`);
      }
    });
  }
  return found;
}

describe('email HTML escaping', () => {
  it('escapeHtml neutralises markup', () => {
    expect(escapeHtml('<a href="https://evil.example">x</a> & co')).toBe('&lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt; &amp; co');
  });

  it('no email builder interpolates a raw name/title/subject into HTML', () => {
    expect(offenders()).toEqual([]);
  });
});
