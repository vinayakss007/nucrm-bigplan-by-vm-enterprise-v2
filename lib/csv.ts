/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Pure, browser-safe CSV escaping (#2340).
 *
 * Single source of truth for spreadsheet-formula-injection neutralisation,
 * deliberately dependency-free: lib/export/index.ts imports the db driver and
 * the job queue, so client components could not reuse its escapeCSV and each
 * "Export CSV" button hand-rolled the quoting half — silently dropping the
 * guard half. Both server endpoints (via escapeCSV) and client pages (via
 * csvRow/csvEscapeValue) now share this module.
 *
 * A string cell whose first character, after any leading spaces, is one of
 * FORMULA_PREFIXES gets a leading apostrophe so Excel/Sheets/LibreOffice
 * treat it as text (OWASP "CSV Injection"). There is no exemption for
 * strings that look numeric: the old `/^[+-]?\d/` exemption let
 * `-1+HYPERLINK(...)` and `+1-cmd|...` through as live formulas. Only values
 * whose JS type is number or bigint are written bare, because the code knows
 * they are numbers and a number cannot carry a formula. Callers that hold a
 * numeric column as a string (Postgres `numeric` arrives as a string) should
 * convert it with Number() first if they want a bare negative number.
 */

/** Characters that trigger formula/DDE execution when a CSV cell is opened. */
export const FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r'];

/**
 * True when a spreadsheet would evaluate the cell as a formula. Leading
 * whitespace other than tab/CR is skipped first, because some spreadsheet
 * importers trim it (` =1+1` still runs); tab and CR are triggers themselves.
 */
function isFormulaLike(str: string): boolean {
  const lead = str.replace(/^[^\S\t\r]+/, '');
  return lead.length > 0 && FORMULA_PREFIXES.includes(lead[0]!);
}

export function csvEscapeValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  // A typed number cannot be a formula: write it bare so -500 stays a number.
  // (-Infinity is not finite and takes the string path, so it is escaped.)
  if ((typeof val === 'number' && Number.isFinite(val)) || typeof val === 'bigint') return String(val);
  let str: string;
  if (val instanceof Date) {
    str = val.toISOString();
  } else if (typeof val === 'object') {
    // JSONB / array cells must round-trip as data, not "[object Object]".
    try {
      str = JSON.stringify(val);
    } catch {
      str = String(val);
    }
  } else {
    str = String(val);
  }

  if (isFormulaLike(str)) {
    str = "'" + str;
  }

  // \r is quoted as well as \n: a lone CR splits rows for Excel-on-Mac and
  // for several parsers, corrupting the sheet structure (#2340 site 4).
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** One CSV record: every value escaped, joined with field separators. */
export function csvRow(values: readonly unknown[]): string {
  return values.map(csvEscapeValue).join(',');
}
