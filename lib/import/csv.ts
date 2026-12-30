/**
 * Shared CSV parser for the tenant import routes (#5247).
 *
 * RFC 4180 style: quoted fields may contain commas, escaped quotes ("") and
 * newlines. The old per-route parsers split on newlines first, so a quoted
 * multi-line value became extra junk rows.
 */
export function parseCsvRecords(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    field = '';
    // Skip rows that are completely blank.
    if (row.some((v) => v.trim() !== '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\r') { if (src[i + 1] === '\n') i++; endRow(); }
    else if (ch === '\n') endRow();
    else field += ch;
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/** Header row -> lowercase snake keys; returns one record per data row. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows = parseCsvRecords(text);
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'));
  return rows.slice(1).map((values) =>
    Object.fromEntries(headers.map((h, i) => [h, values[i]?.trim() ?? ''])),
  );
}
