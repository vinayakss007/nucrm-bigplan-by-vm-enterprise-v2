/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #3773 — ratchet client/server payload-contract mismatches.
 *
 * 12 of the 19 bugs filed on 2026-11-21 were one class: a client read a field
 * the matching API route never returns (`contacts` vs `data`, snake_case vs
 * camelCase), or sent a field its Zod schema strips. #655 and #2289 tried to
 * fix the envelope once and were closed; the class recurred. This guard pins
 * the current surface in an exact ledger so it can only SHRINK: a new client
 * read that no matching route declares fails CI, and a fixed mismatch must
 * drop its ledger entry. Mirrors guard:api-envelope's ratchet shape.
 *
 * Usage:
 *   node scripts/check-contract-shape.mjs            # verify
 *   node scripts/check-contract-shape.mjs --update    # regenerate the ledger
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const ROOT = join(import.meta.dirname, '..');
export const LEDGER = 'scripts/contract-shape-ledger.json';

/** Fields that are part of the canonical envelope or ordinary JS plumbing. */
const IGNORED = new Set([
  'data', 'total', 'unread', 'limit', 'offset', 'ok', 'error', 'message', 'code',
  'success', 'result', 'meta', 'pagination', 'count', 'items', 'rows',
  'map', 'filter', 'length', 'then', 'catch', 'finally', 'has', 'get', 'set',
  'keys', 'values', 'entries', 'toString', 'includes', 'find', 'some', 'every',
  'reduce', 'sort', 'slice', 'concat', 'join', 'push', 'pop', 'shift', 'unshift',
  'indexOf', 'forEach', 'toLowerCase', 'toUpperCase', 'trim', 'split', 'replace',
  'match', 'test', 'charAt', 'substr', 'substring', 'startsWith', 'endsWith',
  'padStart', 'padEnd', 'at', 'flat', 'flatMap', 'findIndex', 'constructor',
  'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toFixed', 'toISOString',
  'valueOf', 'name', 'id', 'status', 'type', 'title', 'body', 'createdAt',
  'updatedAt', 'deletedAt', 'userId', 'tenantId',
]);

/** Bodies of every `json({ ... })` object literal in a route file. */
function jsonBodies(src) {
  const bodies = [];
  const re = /\bjson\s*\(\s*\{/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 0, quote = null, close = -1;
    for (let i = open; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === '\\') { i++; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
      if (c === '{' || c === '[' || c === '(') depth++;
      else if (c === '}' || c === ']' || c === ')') {
        depth--;
        if (depth === 0) { close = i; break; }
      }
    }
    if (close >= 0) bodies.push(src.slice(open + 1, close));
  }
  return bodies;
}

/** End index (exclusive) of the value starting at `start`, if it is an object literal. */
function objectAt(body, start) {
  let i = start;
  while (i < body.length && /\s/.test(body[i])) i++;
  if (body[i] !== '{') return null;
  const open = i;
  let depth = 0, quote = null;
  for (; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 0) return { open, close: i };
    }
  }
  return null;
}

/**
 * Property keys of one object body. `nested` optionally collects
 * [key, nestedObjectBody] for values that are object literals.
 */
function objectKeys(body, nested) {
  const keys = new Set();
  let depth = 0, quote = null;
  for (let j = 0; j < body.length; j++) {
    const c = body[j];
    if (quote) {
      if (c === '\\') { j++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    if (depth !== 0) continue;
    const tail = body.slice(j);
    const km = /^([A-Za-z_$][\w$]*)\s*:/.exec(tail);
    if (km) {
      keys.add(km[1]);
      if (nested) {
        const span = objectAt(body, j + km[0].length);
        if (span) nested.push([km[1], body.slice(span.open + 1, span.close - 1)]);
      }
      j += km[0].length - 1;
      continue;
    }
    // Shorthand `{ backups }` declares the key too. Only at a property start
    // (after the opening brace or a top-level comma), so a bare identifier
    // that is a VALUE (`{ data: backups }`) is not counted.
    const prev = body.slice(0, j).replace(/\s+$/, '').slice(-1);
    if (prev === '' || prev === ',' || prev === '{') {
      const sm = /^([A-Za-z_$][\w$]*)\s*(?=[,}]|$)/.exec(tail);
      if (sm) { keys.add(sm[1]); j += sm[0].length - 1; }
    }
  }
  return keys;
}

/**
 * Top-level keys of every `json({ ... })` object literal in a route file.
 * Comments are stripped first: a `"quoted word"` in a comment otherwise opens a
 * string the brace matcher never closes, and the route reads as declaring
 * nothing (#4513).
 */
export function responseKeys(src) {
  const keys = new Set();
  for (const body of jsonBodies(stripComments(src))) for (const k of objectKeys(body)) keys.add(k);
  return keys;
}

/**
 * One level of declared nesting, as `outer.inner` paths (#4513): a route that
 * answers `json({ data: { submissions } })` declares `data.submissions`, so a
 * client reading `resp?.data?.submissions` is verifiable instead of pinned.
 * Only object-literal values are expanded; `data: rows` declares nothing
 * nested and a `data.x` read against it stays a finding, as before.
 */
export function responsePaths(src) {
  const paths = new Set();
  for (const body of jsonBodies(stripComments(src))) {
    const nested = [];
    objectKeys(body, nested);
    for (const [outer, innerBody] of nested) {
      for (const inner of objectKeys(innerBody)) paths.add(`${outer}.${inner}`);
    }
  }
  return paths;
}

/**
 * Resolve an API URL to a tracked route file, tolerating dynamic segments.
 * An exact literal segment beats a dynamic one: `/reports/team-performance`
 * is that route, not `/reports/[id]` (which matches anything in the slot).
 */
export function routeForUrl(url, routeFiles) {
  const path = (url.split('?')[0] || '').replace(/\/+$/, '');
  if (!path.startsWith('/api')) return null;
  const segs = path.split('/').filter(Boolean);
  let best = null;
  let bestDynamic = Infinity;
  for (const rf of routeFiles) {
    const apiSegs = rf.replace(/\/route\.ts$/, '').split(/[/\\]/).filter(Boolean).slice(1);
    if (apiSegs.length !== segs.length) continue;
    let ok = true;
    let dynamic = 0;
    for (let i = 0; i < segs.length; i++) {
      if (/^\[.*\]$/.test(apiSegs[i])) { dynamic++; continue; }
      if (apiSegs[i] !== segs[i]) { ok = false; break; }
    }
    if (ok && dynamic < bestDynamic) { best = rf; bestDynamic = dynamic; }
  }
  return best;
}

export function collectQueryVars(src) {
  const vars = new Set();
  const re = /const\s*\{([^}]*)\}\s*=\s*useApiQuery\b/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    for (const part of m[1].split(',')) {
      const p = part.trim();
      const alias = /^data\s*:\s*([A-Za-z_$][\w$]*)/.exec(p);
      if (alias) vars.add(alias[1]);
      else if (p === 'data') vars.add('data');
    }
  }
  // `const result = useApiQuery(...)` → `result.data?.x`
  const whole = /const\s+([A-Za-z_$][\w$]*)\s*=\s*useApiQuery\b/g;
  while ((m = whole.exec(src)) !== null) vars.add(`${m[1]}.data`);
  return vars;
}

export function apiUrls(src) {
  const urls = new Set();
  // First arg may be a bracketed array containing commas (`['tenant', 'me']`),
  // so match a whole `[...]` OR non-comma chars before the URL second arg.
  // The generic may nest (`Partial<Loc>`), so `[^>]*` would stop at the inner
  // `>` and lose the call entirely. `[^(]*` runs to the call's own `(`.
  const re = /useApiQuery\s*(?:<[^(]*>)?\s*\(\s*(?:\[[^\]]*\]|[^,])+,\s*['"`]([^'"`]+)['"`]/g;
  let m;
  while ((m = re.exec(src)) !== null) urls.add(m[1]);
  // The canonical client helpers take the URL as their FIRST argument
  // (`fetchJsonOrThrow('/api/x', …)`, `apiFetcher<T>('/api/x')`). They read a
  // route too, so they resolve like useApiQuery's URL instead of leaving the
  // file's reads pinned in the ledger.
  const direct = /(?:fetchJsonOrThrow|apiFetcher)\s*(?:<[^(]*>)?\s*\(\s*['"`]([^'"`]+)['"`]/g;
  while ((m = direct.exec(src)) !== null) urls.add(m[1]);
  return urls;
}

export function readKeys(src, vars) {
  const keys = new Set();
  for (const v of vars) {
    const prefix = v.includes('.') ? v.replace(/\./g, '\\.') : v;
    // One match per access CHAIN, so `resp?.data?.submissions` is the path
    // `data.submissions` (checked against declared nesting), not two loose
    // first-level names (#4513).
    // `(?<![\\w$.])` keeps a var from matching inside another expression:
    // with `const { data } = use…` and `submissionsData?.data?.submissions`,
    // a bare `\\bdata` matched the property access and pinned a key the
    // forms route never returns (#4513).
    const re = new RegExp(`(?<![\\w$.])${prefix}((?:[ \\t]*\\??\\.[ \\t]*[A-Za-z_$][\\w$]*)+)`, 'g');
    let m;
    while ((m = re.exec(src)) !== null) {
      const segs = m[1].split('.').map((s) => s.replace(/[^A-Za-z0-9_$]/g, '')).filter(Boolean);
      // A chain through a JS method (`subs.toLocaleString`) ends the DATA path
      // at the method: keep the field before it, not the method name.
      const cut = segs.findIndex((s) => IGNORED.has(s));
      // Only shorten the path when data precedes the method; a lone plumbing name is
      // returned as before and dropped by the caller's IGNORED filter.
      const dataSegs = cut > 0 ? segs.slice(0, cut) : segs;
      if (dataSegs.length > 0) keys.add(dataSegs.join('.'));
    }
  }
  return keys;
}

/**
 * Strip comments before scanning reads: prose like "form. No field…" in a
 * comment otherwise parses as a property access (#4513). The `http://`
 * escape keeps a URL in a string from being cut.
 */
export function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Findings for one client file: reads no matching route declares. */
export function contractFindings(src, routeFiles) {
  src = stripComments(src);
  const urls = [...apiUrls(src)];
  const declared = new Set();
  const declaredPaths = new Set();
  for (const url of urls) {
    const rf = routeForUrl(url, routeFiles);
    if (!rf) continue;
    const routeSrc = readFileSync(join(ROOT, rf), 'utf8');
    for (const k of responseKeys(routeSrc)) declared.add(k);
    for (const p of responsePaths(routeSrc)) declaredPaths.add(p);
  }
  const keys = readKeys(src, collectQueryVars(src));
  const nestedUnder = (first) => [...declaredPaths].some((p) => p.startsWith(`${first}.`));
  return [...keys].filter((k) => {
    const segs = k.split('.');
    const first = segs[0];
    if (IGNORED.has(segs[segs.length - 1])) return false;
    // The old screen checked the first field after the query variable; keep
    // that answer whenever the route cannot describe the value's shape
    // (`user` is a row variable, not an object literal).
    if (!declared.has(first)) return true;
    if (segs.length === 1 || !nestedUnder(first)) return false;
    // The route DOES spell this object out: a deeper read must be one of its
    // declared paths, not merely start at a declared key.
    return !declaredPaths.has(k);
  }).sort();
}

export function checkContractShape(files, readFile, entries, routeFiles) {
  const problems = [];
  const seen = new Set();
  for (const file of files) {
    const found = contractFindings(readFile(file), routeFiles);
    if (found.length === 0) continue;
    seen.add(file);
    const pinned = entries[file];
    if (pinned === undefined) {
      problems.push(`${file} reads ${found.join(', ')} with no matching response key — use the API's real field names, or update ${LEDGER} with review (#3773).`);
    } else if (JSON.stringify(found) !== JSON.stringify(pinned)) {
      problems.push(`${file} contract reads changed from [${pinned.join(', ')}] to [${found.join(', ')}] — the surface may only shrink; re-measure with review (#3773).`);
    }
  }
  for (const file of Object.keys(entries)) {
    if (!seen.has(file)) {
      problems.push(`${file} is pinned in ${LEDGER} but no longer has contract findings — remove the stale entry to ratchet down (#3773).`);
    }
  }
  return problems;
}

function main() {
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  const routeFiles = git(['ls-files', '--', 'app/api/**/route.ts']).split('\n').map((s) => s.trim()).filter(Boolean).sort();
  const files = git(['ls-files', '--', 'app/**/*.tsx', 'components/**/*.tsx']).split('\n').map((s) => s.trim()).filter(Boolean).sort();
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');
  const ledgerPath = join(ROOT, LEDGER);

  if (process.argv.includes('--update')) {
    const entries = {};
    for (const file of files) {
      const found = contractFindings(read(file), routeFiles);
      if (found.length > 0) entries[relative(ROOT, file).split(sep).join('/')] = found;
    }
    writeFileSync(ledgerPath, `${JSON.stringify(
      Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))), null, 2,
    )}\n`);
    console.log(`[check-contract-shape] ledger updated: ${Object.keys(entries).length} client file(s) with pinned findings.`);
    return;
  }

  const entries = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const problems = checkContractShape(files, read, entries, routeFiles);
  if (problems.length > 0) {
    console.error(`\u2716 contract-shape guard failed (#3773):\n\n  ${problems.join('\n  ')}\n`);
    process.exitCode = 1;
    return;
  }
  console.log(`[check-contract-shape] OK — ${files.length} client file(s) scanned against ${routeFiles.length} route(s); ${Object.keys(entries).length} pinned finding(s), no new mismatches.`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
