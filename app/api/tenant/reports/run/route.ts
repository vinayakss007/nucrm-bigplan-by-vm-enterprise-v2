/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireAuth, requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, companies, deals, tasks, leads } from '@/drizzle/schema';
import { eq, and, desc, sql, gt, lt, inArray, getTableColumns, type Column, type SQL } from 'drizzle-orm';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { readJsonBody, validateBody } from '@/lib/api/validate';
import { runReportSchema } from '@/lib/api/schemas/api-c-1';
import { withApiRoute } from '@/lib/api/with-api-route';
import { logError } from '@/lib/errors-server';
import { REPORT_COLUMNS } from '@/lib/reports/report-columns';
import { ownerScope } from '@/lib/api/owner-scope';
import { notArchived } from '@/lib/api/deals-archive-filter';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { assertReadableFields, unreadableFields, RestrictedReportFieldError } from '@/lib/reports/report-access';

 
 

// deals.stage_id is a uuid. Both aggregates and the deals report expose the
// stage's *name* under the key `stage`, because a bar labelled with an
// unparseable id is not a report. Correlated on the outer FROM, which is always
// the entity's own table.
const DEAL_STAGE_EXPR = sql`(select ds.name from deal_stages ds where ds.id = deals.stage_id and ds.tenant_id = deals.tenant_id)::text`;

// Keys here are what the caller sees; values are the expressions that produce
// them. Anything not listed must be a real column on the table.
const DERIVED: Record<string, Record<string, SQL>> = {
  contacts: {
    company_name: sql`(select co.name from companies co where co.id = contacts.company_id and co.tenant_id = contacts.tenant_id)::text`,
  },
  deals: {
    stage: DEAL_STAGE_EXPR,
    company_name: sql`(select co.name from companies co where co.id = deals.company_id and co.tenant_id = deals.tenant_id)::text`,
    contact_name: sql`(select concat(c.first_name, ' ', c.last_name) from contacts c where c.id = deals.contact_id and c.tenant_id = deals.tenant_id)::text`,
  },
  companies: {
    // `size` is the name every client of this API already uses; the column is
    // company_size.
    size: sql`companies.company_size::text`,
  },
  tasks: {
    contact_name: sql`(select concat(c.first_name, ' ', c.last_name) from contacts c where c.id = tasks.contact_id and c.tenant_id = tasks.tenant_id)::text`,
  },
  leads: {},
  pipeline: {},
  revenue: {},
};

/** A name the schema cannot answer — bad input, answered 400. */
export class UnknownReportFieldError extends Error {
  constructor(table: string, field: string) {
    super(`Unknown field '${field}' for report '${table}'`);
    this.name = 'UnknownReportFieldError';
  }
}

/** A filter value the column cannot hold — bad input, answered 400. */
export class UnusableReportFilterValueError extends Error {
  constructor(field: string, value: unknown) {
    super(`Filter value '${String(value).slice(0, 40)}' is not a date, and '${field}' is a date column`);
    this.name = 'UnusableReportFilterValueError';
  }
}

/** A row count the endpoint cannot honour — bad input, answered 400. */
export class UnusableReportLimitError extends Error {
  constructor(value: unknown) {
    super(`Limit '${String(value).slice(0, 40)}' is not a positive whole number of rows`);
    this.name = 'UnusableReportLimitError';
  }
}

export const REPORT_LIMIT_DEFAULT = 100;
/** Server policy, not the caller's request: a report never reads more than this many rows. */
export const REPORT_LIMIT_MAX = 1000;

/**
 * The rows a report is allowed to read.
 *
 * `Math.min(Number(limit) || 100, 1000)` got three answers wrong and hid all
 * three: a non-positive or non-numeric limit fell through the `||` (only `0`,
 * `''`, `NaN` are falsy, so `-1` survived as `-1`) and drizzle then **dropped the
 * LIMIT clause entirely** — measured, not guessed: a negative or NaN argument
 * emits `select … from "deals"` with no `limit` at all, and the endpoint answered
 * 200 with the whole tenant. `0` silently became 100, and a fractional count was
 * bound as given. Rejecting instead of guessing is the same treatment this file
 * already gives an unknown field and an unusable date: bad input, not an outage —
 * the alternative is a successful-looking wrong answer.
 */
export function resolveLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return REPORT_LIMIT_DEFAULT;
  if (typeof raw !== 'number' && typeof raw !== 'string') throw new UnusableReportLimitError(raw);
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new UnusableReportLimitError(raw);
  return Math.min(n, REPORT_LIMIT_MAX);
}

/** Registry entry: a real pg table plus the columns this builder reads. */
type RegistryTable = AnyPgTable & {
  tenantId: Column;
  createdAt: Column;
  deletedAt?: Column;
};

function columnsBySqlName(table: object): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const col of Object.values(getTableColumns(table as never))) {
    const name = (col as { name?: string }).name;
    if (name) out.set(name, col);
  }
  return out;
}

/**
 * Public name → the expression that produces it.
 *
 * `db.select()` does not accept bare column-name strings: an array of strings
 * recurses until the stack overflows, so the whole endpoint answered 500 for
 * every report type — there is no Postgres error to read, the query never got
 * built. Names are resolved against the table's own columns here, which also
 * turns the drifted lists (deals.value, companies.employee_count, leads.status)
 * into a 400 we control instead of a crash.
 */
export function resolveField(tableKey: string, name: string): unknown {
  const derived = DERIVED[tableKey];
  if (derived && name in derived) return derived[name];
  const table = TABLES[tableKey];
  if (!table) throw new UnknownReportFieldError(tableKey, name);
  const col = columnsBySqlName(table).get(name);
  if (!col) throw new UnknownReportFieldError(tableKey, name);
  return col;
}

const TABLES: Record<string, RegistryTable> = { contacts, companies, deals, tasks, leads };

/**
 * Finder2 #3: the row narrowing each entity's own list route applies, so a
 * report cannot read rows the list hides: the caller's owner scope by the
 * entity's `view_all`, and archived contacts and deals.
 */
function visibilityConditions(ctx: AuthContext, entity: string): SQL[] {
  const out: SQL[] = [];
  const owned = { contacts, companies, deals, tasks, leads }[entity as 'contacts'];
  if (owned) {
    const scope = ownerScope(ctx, `${entity}.view_all`, owned);
    if (scope) out.push(scope);
  }
  if (entity === 'contacts') out.push(eq(contacts.isArchived, false));
  if (entity === 'deals') out.push(notArchived());
  return out;
}

function buildSelection(tableKey: string, names: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of names) out[name] = resolveField(tableKey, name);
  return out;
}

/**
 * A timestamp column cannot bind a string: drizzle maps the value with
 * `column.toDriverValue`, which calls `.toISOString()`, so any string — the
 * shape every filter arrives in, and what a saved report stores — threw a
 * TypeError and the endpoint answered 500. Parse here, and refuse a value that
 * is not a date rather than binding `Invalid Date` and letting Postgres judge.
 */
function coerceFilterValue(expr: unknown, field: string, value: unknown): unknown {
  const getSQLType = (expr as { getSQLType?: () => string } | null)?.getSQLType;
  const sqlType = typeof getSQLType === 'function' ? getSQLType.call(expr) : '';
  if (!/timestamp|date/.test(sqlType)) return value;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new UnusableReportFilterValueError(field, value);
  return parsed;
}

/** `filters` accepts `"value"` (equals) or `{ value, op }`. */
export function filterCondition(tableKey: string, field: string, raw: unknown): SQL {
  const expr = resolveField(tableKey, field) as never;
  // #2662: either key marks the `{ value, op }` shape. Testing only `'value' in raw`
  // meant `{ "op": "is_null" }` — a null test, which carries no value by definition —
  // was read as "the object is the value": `"contacts"."city" = $1` bound to
  // `{op:"is_null"}` on a text column, and `400 Filter value '[object Object]' is not
  // a date` on a timestamp one. The `op` line below already recognised this shape.
  const isOperatorObject = typeof raw === 'object' && raw !== null && ('value' in raw || 'op' in raw);
  const value = isOperatorObject ? (raw as { value?: unknown }).value : raw;
  const op = isOperatorObject ? String((raw as { op?: unknown }).op ?? 'equals') : 'equals';

  if (value === null || value === undefined || value === '') {
    return op === 'is_null' ? sql`${expr} is null` : sql`true`;
  }
  const usable = coerceFilterValue(expr, field, value);
  switch (op) {
    case 'contains': return sql`${expr}::text ilike ${`%${String(value)}%`}`;
    case 'gt': return gt(expr as never, usable as never);
    case 'lt': return lt(expr as never, usable as never);
    case 'in': {
      const list = Array.isArray(usable) ? usable : String(usable).split(',').map(s => s.trim()).filter(Boolean);
      if (list.length === 0) return sql`false`;
      return inArray(expr as never, list.map(item => coerceFilterValue(expr, field, item)) as never);
    }
    default: return eq(expr as never, usable as never);
  }
}

/**
 * `filters` in the two shapes this API is actually called with, as
 * `[field, raw]` pairs — see #2661.
 *
 * The record is what the builder posts since `toStoredFilters` existed; the
 * `[{ column, op, value }]` array is what the builder posted before it, what
 * `lib/reports/report-filters.ts` still decodes for display, and what
 * `platform_settings` therefore still holds for reports saved back then. It used
 * to be discarded here, so the UI showed a report's filter rows as applied while
 * the query read the whole table — and a direct caller posting the array form got
 * the same confident, unfiltered, still-labelled-as-filtered answer.
 *
 * Pairs rather than a record, because `fromStoredFilters` folds duplicate columns
 * and rewrites an operator it does not offer to `equals`: a range filter
 * (`amount gt 1000` and `amount lt 50000`) would lose one side, and `is_null` —
 * which `filterCondition` answers as `is null`, not as equality on an empty string
 * — would stop being a filter at all.
 */
export function filterPairs(filters: unknown): [string, unknown][] {
  if (!filters || typeof filters !== 'object') return [];
  if (!Array.isArray(filters)) return Object.entries(filters as Record<string, unknown>);
  return (filters as Record<string, unknown>[])
    // `field` as well as `column`: the declarative configs this file used to carry
    // (`revenue`'s, removed in the #2389 round) spelled the key `field`.
    .map(row => [String(row?.column ?? row?.field ?? ''), { value: row?.value, op: row?.op }] as [string, unknown])
    .filter(([field]) => field !== '');
}

/**
 * One predicate per entry of the request's `filters`, resolved against
 * `tableKey`. Shared by both branches of `runReportForTenant` so an aggregate
 * cannot be added that reads its tenant, its tombstones and its own `where`
 * while throwing the customer's filters away (#2657).
 */
export function filterConditions(tableKey: string, filters: unknown): SQL[] {
  return filterPairs(filters).map(([field, raw]) => filterCondition(tableKey, field, raw));
}

// Aggregates keep their own selection because their shape is fixed: one
// dimension plus the counts. Exported only so the test can render them.
export const REPORT_AGGREGATES: Record<string, {
  table: RegistryTable;
  // The name `filters` are resolved against. `table` is a drizzle object and the
  // registry that resolves a filter field is keyed by name, so an aggregate has
  // to name its base table: a `pipeline` filter is a `deals` filter, and
  // `pipeline` itself is not a key in `TABLES`.
  filterKey: string;
  select: Record<string, unknown>;
  groupBy: SQL;
  where?: SQL;
  /** Finder2 #3: the field the rows are grouped by, checked against field rules. */
  groupField: string;
  /** Finder2 #3: output key → the field it totals; dropped if unreadable. */
  metricFields: Record<string, string>;
}> = {
  pipeline: {
    table: deals,
    filterKey: 'deals',
    select: {
      stage: DEAL_STAGE_EXPR,
      count: sql`count(*)::int`,
      total_value: sql`sum(deals.amount::numeric)::numeric`,
    },
    groupBy: DEAL_STAGE_EXPR,
    groupField: 'stage',
    metricFields: { total_value: 'amount' },
  },
  revenue: {
    table: deals,
    filterKey: 'deals',
    select: {
      stage: DEAL_STAGE_EXPR,
      count: sql`count(*)::int`,
      revenue: sql`sum(deals.amount::numeric)::numeric`,
    },
    groupBy: DEAL_STAGE_EXPR,
    groupField: 'stage',
    metricFields: { revenue: 'amount' },
    // "Revenue" means closed business. The declarative `filters: [{field,value}]`
    // this config used to carry was never read by the handler, so the report
    // totalled every open and lost deal too and the number was wrong silently.
    where: sql`${deals.wonAt} is not null`,
  },
};

// Exported only so the test can assert every advertised name resolves.
export const REPORT_ROW_TYPES = Object.keys(REPORT_COLUMNS).filter(k => !(k in REPORT_AGGREGATES));

/** Everything `runReportForTenant` will actually run — rows or aggregates. */
export const REPORT_TYPES = [...Object.keys(REPORT_COLUMNS), ...Object.keys(REPORT_AGGREGATES)];

export type ReportRunFailure = { error: string; status: number };
export type ReportRunSuccess = { rows: Record<string, unknown>[]; reportType: string };

/**
 * The report executor.
 *
 * Exported because a saved report runs through exactly this code: the run
 * handler used to call `public.execute_saved_report`, a plpgsql stub that
 * returned `{rows: [], total: 0}` whatever the data was, so pressing "Run" on
 * any saved report answered a confident empty table.
 */
export async function runReportForTenant(
  ctx: AuthContext,
  body: Record<string, unknown>,
): Promise<ReportRunSuccess | ReportRunFailure> {
  const tenantId = ctx.tenantId;
  const reportType = typeof body.report_type === 'string' ? body.report_type : '';
  const filters = body.filters;

  try {
    // Resolved before the branch, so a caller cannot be told "here is your
    // report" for a `limit` that the aggregate side then ignores. Aggregates are
    // grouped by deal stage — a handful of rows — so the cap is not a truncation
    // risk there, but an unusable request is still refused either way.
    const limit = resolveLimit(body.limit);

    const aggregate = REPORT_AGGREGATES[reportType];
    if (!aggregate && !(reportType in REPORT_COLUMNS)) {
      return { error: 'Invalid report type', status: 400 };
    }

    let query;
    let conditions;
    if (aggregate) {
      conditions = [eq(aggregate.table.tenantId, tenantId) as never];
      // #2389: the row branch below filters tombstones and this one did not, so
      // `pipeline` and `revenue` counted deleted deals while the exported rows
      // behind them did not — the chart and its own detail disagreed with no way
      // for the user to reconcile them. Derived from the table, the same way the
      // row branch does it, rather than repeated in each REPORT_AGGREGATES entry.
      if (aggregate.table.deletedAt) {
        conditions.push(sql`${aggregate.table.deletedAt} IS NULL` as never);
      }
      if (aggregate.where) conditions.push(aggregate.where as never);
      // Finder2 #3: owner scope and field rules, as the deals list applies them.
      // Filtering or grouping on an unreadable field is refused; a total of an
      // unreadable field is left out of the result.
      await assertReadableFields(ctx, aggregate.filterKey, [
        aggregate.groupField,
        ...filterPairs(filters).map(([field]) => field),
      ]);
      for (const predicate of visibilityConditions(ctx, aggregate.filterKey)) {
        conditions.push(predicate as never);
      }
      const hidden = new Set(await unreadableFields(ctx, aggregate.filterKey, Object.values(aggregate.metricFields)));
      const selection = Object.fromEntries(Object.entries(aggregate.select)
        .filter(([key]) => !hidden.has(aggregate.metricFields[key] ?? '')));
      // #2657: the row branch below applied the request's `filters` and this one
      // did not, so a pipeline chart "filtered" on stage, amount or owner drew
      // every deal in the tenant and the response still reported `report_type:
      // pipeline` as though it had honoured them. Tombstones in this same branch
      // were the identical defect and got fixed in #2389; filters did not.
      for (const predicate of filterConditions(aggregate.filterKey, filters)) {
        conditions.push(predicate as never);
      }
      query = db
        .select(selection as never)
        .from(aggregate.table as never)
        .where(and(...conditions))
        .groupBy(aggregate.groupBy as never);
    } else {
      const table = TABLES[reportType];
      if (!table) return { error: 'Invalid report type', status: 400 };
      conditions = [eq(table.tenantId, tenantId) as never];
      if (table.deletedAt) {
        conditions.push(sql`${table.deletedAt} IS NULL` as never);
      }
      // Finder2 #3: a filter on a field the role cannot read is refused rather
      // than run (it would answer yes/no questions about the hidden value), and
      // the rows are narrowed the way the entity's own list narrows them.
      await assertReadableFields(ctx, reportType, filterPairs(filters).map(([field]) => field));
      for (const predicate of visibilityConditions(ctx, reportType)) {
        conditions.push(predicate as never);
      }
      // Filters are applied for every field the report actually returns. The
      // handler used to look for four hard-coded keys and drop everything else,
      // so a report "filtered" on industry, amount or stage silently returned
      // the whole table and still presented itself as filtered.
      for (const predicate of filterConditions(reportType, filters)) {
        conditions.push(predicate as never);
      }
      const names = REPORT_COLUMNS[reportType as keyof typeof REPORT_COLUMNS];
      if (!names) return { error: 'Invalid report type', status: 400 };
      query = db
        .select(buildSelection(reportType, names) as never)
        .from(table)
        .where(and(...conditions))
        .orderBy(desc(table.createdAt))
        .limit(limit);
    }

    const raw = (await query) as Record<string, unknown>[];
    // Finder2 #3: drop the columns the role may not read, as every list does.
    const rows = aggregate ? raw : await enforceFieldRead(ctx, reportType, raw);
    return { rows, reportType };
  } catch (err) {
    // An unknown field is bad input, not an outage. It used to reach drizzle and
    // either overflow the stack (500) or throw inside Postgres. Resolution
    // happens while building the query, so this has to cover the build too.
    if (err instanceof UnknownReportFieldError || err instanceof UnusableReportFilterValueError || err instanceof UnusableReportLimitError
      || err instanceof RestrictedReportFieldError) {
      return { error: err.message, status: 400 };
    }
    throw err;
  }
}

export const POST = withApiRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await rateLimitMutating(request, 'reports', 'post');
    if (rateLimited) return rateLimited;
    const ctx = await requireAuth(request);
    if (ctx instanceof NextResponse) return ctx;

    const deny = requirePerm(ctx, 'reports.view');
    if (deny) return deny;

    const validated = validateBody(runReportSchema, await readJsonBody(request));
    if (validated instanceof NextResponse) return validated;
    const result = await runReportForTenant(ctx, validated.data);
    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json({
      data: result.rows,
      meta: {
        count: result.rows.length,
        report_type: result.reportType,
        generated_at: new Date().toISOString(),
      },
    });
 

 
  } catch (err) {
    await logError({ error: err, context: 'report run POST', requestMethod: 'POST' });
    return apiError(err);
  }
});
