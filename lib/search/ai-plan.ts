/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Natural-language search plans (#4692).
 *
 * The model is allowed to *propose* a search, never to execute one: this
 * validator turns its JSON into the same bounded filter object the existing
 * advanced-search route already accepts, drops anything it does not recognise,
 * and falls back to the plain query on any doubt. The deterministic search is
 * therefore always the thing that runs.
 */

export type AiSearchType = 'all' | 'contacts' | 'leads' | 'deals' | 'companies' | 'tasks';

/** Mirrors the page's SearchFilters; every field is optional and bounded. */
export interface AiSearchFilters {
  status?: string[];
  stage?: string[];
  source?: string[];
  industry?: string[];
  priority?: string[];
  dateFrom?: string;
  dateTo?: string;
  valueMin?: number;
  valueMax?: number;
  tags?: string[];
}

export interface AiSearchResult {
  query: string;
  type: AiSearchType;
  filters: AiSearchFilters;
  /** false means this is the deterministic fallback, not a model answer. */
  ai: boolean;
}

const TYPES: readonly AiSearchType[] = ['all', 'contacts', 'leads', 'deals', 'companies', 'tasks'];
const MAX_QUERY = 200;
const MAX_LIST = 10;
const MAX_LIST_ITEM = 80;

const LIST_FIELDS = ['status', 'stage', 'source', 'industry', 'priority', 'tags'] as const;

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim().slice(0, MAX_LIST_ITEM))
    .filter(Boolean)
    .slice(0, MAX_LIST);
  return out.length > 0 ? out : undefined;
}

function day(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? undefined : value;
}

function amount(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The plan to run when the model is unavailable or unreadable: plain search. */
export function fallbackSearchPlan(query: string): AiSearchResult {
  return { query: query.trim().slice(0, MAX_QUERY), type: 'all', filters: {}, ai: false };
}

/**
 * Validate one model answer. Never throws: malformed JSON, a non-object or a
 * nonsense field each degrade to the fallback rather than to a broken search.
 */
export function parseAiSearchPlan(raw: string, fallbackQuery: string): AiSearchResult {
  const fallback = fallbackSearchPlan(fallbackQuery);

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
  const type = typeof record['type'] === 'string' && (TYPES as readonly string[]).includes(record['type'])
    ? (record['type'] as AiSearchType)
    : 'all';
  const query = typeof record['query'] === 'string' && record['query'].trim()
    ? record['query'].trim().slice(0, MAX_QUERY)
    : fallback.query;

  const rawFilters = record['filters'];
  const source = rawFilters && typeof rawFilters === 'object' && !Array.isArray(rawFilters)
    ? (rawFilters as Record<string, unknown>)
    : {};

  const filters: AiSearchFilters = {};
  for (const field of LIST_FIELDS) {
    const list = stringList(source[field]);
    if (list) filters[field] = list;
  }
  const dateFrom = day(source['dateFrom']);
  const dateTo = day(source['dateTo']);
  const valueMin = amount(source['valueMin']);
  const valueMax = amount(source['valueMax']);
  if (dateFrom) filters.dateFrom = dateFrom;
  if (dateTo) filters.dateTo = dateTo;
  if (valueMin !== undefined) filters.valueMin = valueMin;
  if (valueMax !== undefined) filters.valueMax = valueMax;

  return { query, type, filters, ai: true };
}
