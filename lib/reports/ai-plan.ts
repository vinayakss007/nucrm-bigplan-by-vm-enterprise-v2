/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Natural-language report plans (#4691).
 *
 * The model proposes a configuration for the existing custom-report form; this
 * validator keeps only what that form and `/api/tenant/reports/run` actually
 * understand: a known report type, columns from REPORT_COLUMNS for that type,
 * and filter rows whose column and operator are both real. Anything else is
 * dropped, and an unreadable answer is a no-op (`ai: false`) so the user's
 * current setup stays exactly as it was.
 */
import { REPORT_COLUMNS, type ReportColumnKey } from './report-columns';
import { REPORT_FILTER_OPS, type ReportFilterRow } from './report-filters';

/** The report types the custom-report form can actually build. */
export type AiReportType = Extract<ReportColumnKey, 'contacts' | 'deals' | 'leads' | 'companies' | 'tasks'>;
export const AI_REPORT_TYPES: readonly AiReportType[] = ['contacts', 'deals', 'leads', 'companies', 'tasks'];

export interface AiReportPlan {
  name: string;
  type: AiReportType;
  columns: string[];
  filters: ReportFilterRow[];
  /** false means "not applied"; the UI keeps the current form untouched. */
  ai: boolean;
}

const MAX_COLUMNS = 12;
const MAX_FILTERS = 8;
const MAX_NAME = 120;
const MAX_FILTER_VALUE = 200;
const OPS = new Set<string>(REPORT_FILTER_OPS.map((op) => op.id));
const DEFAULT_COLUMNS = 5;

export function fallbackReportPlan(): AiReportPlan {
  return { name: '', type: 'contacts', columns: [], filters: [], ai: false };
}

function isType(value: unknown): value is AiReportType {
  return typeof value === 'string' && (AI_REPORT_TYPES as readonly string[]).includes(value);
}

export function parseAiReportPlan(raw: string): AiReportPlan {
  const fallback = fallbackReportPlan();

  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;

  const record = parsed as Record<string, unknown>;
  const type: AiReportType = isType(record['type']) ? record['type'] : 'contacts';
  const allowed = new Set(REPORT_COLUMNS[type]);

  const rawColumns = Array.isArray(record['columns']) ? record['columns'] : [];
  const columns = rawColumns
    .filter((c): c is string => typeof c === 'string' && allowed.has(c))
    .slice(0, MAX_COLUMNS);
  const finalColumns = columns.length > 0 ? columns : REPORT_COLUMNS[type].slice(0, DEFAULT_COLUMNS);

  const rawFilters = Array.isArray(record['filters']) ? record['filters'] : [];
  const filters: ReportFilterRow[] = [];
  for (const item of rawFilters) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const column = typeof row['column'] === 'string' && allowed.has(row['column']) ? row['column'] : null;
    const value = typeof row['value'] === 'string' ? row['value'].trim().slice(0, MAX_FILTER_VALUE) : '';
    if (!column || !value) continue;
    const op = typeof row['op'] === 'string' && OPS.has(row['op']) ? row['op'] : 'equals';
    filters.push({ column, op, value });
    if (filters.length === MAX_FILTERS) break;
  }

  const name = typeof record['name'] === 'string' && record['name'].trim()
    ? record['name'].trim().slice(0, MAX_NAME)
    : `${type} report`;

  return { name, type, columns: finalColumns, filters, ai: true };
}
