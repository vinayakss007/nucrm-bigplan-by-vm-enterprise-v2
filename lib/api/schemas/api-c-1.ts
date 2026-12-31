/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 batch api-c-1: request-body schemas for plugins, quotes, reports,
 * advanced search, segments, services and SLA policies. Each schema mirrors
 * the keys its handler reads (names, optionality, types); anything a handler
 * never reads is stripped by Zod's default object behaviour. Imported directly
 * by the routes, not through the `@/lib/api/schemas` barrel.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

// ── Shared field helpers ──

/** A number, or a numeric string as forms send it (`"12.50"`). */
const numericLike = z.union([z.number().finite(), z.string().trim().max(32).regex(/^-?\d+(\.\d+)?$/, 'must be a number')]);
/** A positive whole number, or its string form. */
const positiveIntLike = z.union([
  z.number().int().positive(),
  z.string().trim().regex(/^\d+$/, 'must be a whole number').transform(Number).pipe(z.number().int().positive()),
]);
/** A string `new Date()` can read; an unreadable one used to reach Postgres as `Invalid Date` (500). */
const dateString = z.string().trim().max(64).refine((v) => !Number.isNaN(Date.parse(v)), 'must be a valid date');
/** Optimistic-concurrency token the PATCH/PUT handlers pass to `new Date()`. */
const expectedUpdatedAt = dateString.nullable().optional();

// ── POST /api/tenant/plugins ──

const PLUGIN_AUTH_TYPES = [
  'bearer', 'basic', 'api_key_header', 'api_key_query',
  'oauth2_client_credentials', 'oauth2_authorization_code', 'none',
] as const;

const secret = z.string().max(4096);
const optionalScope = z.string().max(1000).optional();

/** Mirrors `PluginAuthConfig` in lib/plugins/types.ts. The create form sends `''` for blank credentials. */
const pluginAuthConfigSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bearer'), token: secret }),
  z.object({ type: z.literal('basic'), username: secret, password: secret }),
  z.object({ type: z.literal('api_key_header'), headerName: z.string().max(200), apiKey: secret }),
  z.object({ type: z.literal('api_key_query'), paramName: z.string().max(200), apiKey: secret }),
  z.object({
    type: z.literal('oauth2_client_credentials'),
    clientId: secret, clientSecret: secret, tokenUrl: z.string().max(2048), scope: optionalScope,
  }),
  // Required-ness and https are checked by validateAuthorizationCodeConfig in the
  // handler, which owns those messages.
  z.object({
    type: z.literal('oauth2_authorization_code'),
    clientId: secret, clientSecret: secret,
    authorizeUrl: z.string().max(2048), tokenUrl: z.string().max(2048), scope: optionalScope,
    accessToken: secret.optional(), refreshToken: secret.optional(), expiresAt: z.number().optional(),
  }),
  z.object({ type: z.literal('none') }),
]);

/** Mirrors `PluginAction` in lib/plugins/types.ts. */
const pluginActionSchema = z.object({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().max(2048),
  bodyTemplate: z.string().max(20000).optional(),
  responseMapping: z.record(z.string(), z.string().max(500)).optional(),
});

export const createPluginSchema = z.object({
  name: z.string().trim().min(1, 'name and baseUrl are required').max(200),
  baseUrl: z.string().trim().min(1, 'name and baseUrl are required').max(2048)
    .refine((v) => URL.canParse(v), 'baseUrl must be a valid URL'),
  authType: z.enum(PLUGIN_AUTH_TYPES).optional(),
  authConfig: pluginAuthConfigSchema.optional(),
  actions: z.array(pluginActionSchema).max(200).optional(),
  customHeaders: z.record(z.string().max(200), z.string().max(4096)).optional(),
  description: z.string().max(5000).nullable().optional(),
  icon: z.string().max(2048).nullable().optional(),
  webhookSecret: z.string().max(4096).nullable().optional(),
});

// ── POST /api/tenant/quotes/[id]/convert-to-invoice ──

/** The body is optional; `due_date` lands in the `invoices.due_date` date column. */
export const convertQuoteToInvoiceSchema = z.object({
  due_date: z.string().trim().max(40)
    .regex(/^\d{4}-\d{2}-\d{2}/, 'due_date must be a date (YYYY-MM-DD)')
    .refine((v) => !Number.isNaN(Date.parse(v)), 'due_date must be a valid date')
    .nullable().optional().or(z.literal('')),
});

// ── PUT/PATCH /api/tenant/quotes/[id] ──

/**
 * Money fields stay number-or-string: the handler's own parse loop answers
 * non-numeric and negative values with field-named messages (#2256), and the
 * concurrency/transition checks own `status`'s vocabulary (#3407).
 */
const quoteMoney = z.union([z.number(), z.string().max(32)]).optional();
export const updateQuoteByIdSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: z.string().trim().min(1).max(40).optional(),
  subtotal: quoteMoney,
  discount: quoteMoney,
  tax: quoteMoney,
  totalAmount: quoteMoney,
  // `expires_at` is a timestamp column and drizzle calls toISOString() on it,
  // so the ISO string the quote page echoes back used to throw (500).
  expiresAt: dateString.transform((v) => new Date(v)).nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
  terms: z.string().max(10000).nullable().optional(),
  // Read only for truthiness ("caller supplied its own timestamp"), never written.
  sentAt: z.unknown().optional(),
  acceptedAt: z.unknown().optional(),
  declinedAt: z.unknown().optional(),
});

// ── /api/tenant/reports/* ──

/** `filters` as `filterPairs()` reads it: a field→value map or a list of `{column|field, value, op}` rows. */
const reportFilters = z.union([z.record(z.string(), z.unknown()), z.array(z.record(z.string(), z.unknown()))]);
/** `resolveLimit()` owns the range check and its message; only the type is checked here. */
const reportLimit = z.union([z.number(), z.string().max(20)]).nullable().optional();

export const updateSavedReportSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  is_public: z.boolean().optional(),
  chart_type: z.string().trim().min(1).max(50).optional(),
  expectedUpdatedAt,
});

export const runSavedReportSchema = z.object({
  filters: reportFilters.nullable().optional(),
  limit: reportLimit,
});

export const runReportSchema = z.object({
  report_type: z.string().trim().min(1, 'Invalid report type').max(50),
  filters: reportFilters.nullable().optional(),
  limit: reportLimit,
});

const builderFilterValue = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

/**
 * `entity`, `metric`, `groupBy` and `metricField` stay plain strings: the
 * handler answers each with its own message ("Invalid entity. Use: ..."), and
 * executeReport() checks groupBy/metricField against the per-entity allowlists.
 */
export const reportBuilderSchema = z.object({
  entity: z.string().max(50),
  metric: z.string().max(20).optional().default('count'),
  metricField: z.string().trim().max(100).optional(),
  groupBy: z.string().trim().max(100).optional().default(''),
  dateRange: z.object({
    from: z.string().max(64).optional(),
    to: z.string().max(64).optional(),
  }).optional(),
  filters: z.record(z.string().max(100), z.union([builderFilterValue, z.array(builderFilterValue).max(200)]))
    .optional().default({}),
  // Clamped to 1..50 by the handler.
  limit: z.union([z.number().int(), z.string().regex(/^-?\d+$/).transform(Number)]).optional().default(20),
});

const CUSTOM_REPORT_TYPES = ['contacts', 'companies', 'deals', 'tasks', 'leads', 'pipeline', 'revenue'] as const;

export const createCustomReportSchema = z.object({
  name: z.string().trim().min(1, 'Name and type required').max(200),
  description: z.string().max(2000).nullable().optional(),
  type: z.enum(CUSTOM_REPORT_TYPES),
  filters: z.record(z.string(), z.unknown()).nullable().optional(),
  columns: z.array(z.string().max(100)).max(200).nullable().optional(),
  groupBy: z.string().max(100).optional(),
  sortBy: z.string().max(100).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

export const deleteCustomReportSchema = z.object({
  id: z.string().trim().min(1).max(100),
});

// ── POST /api/tenant/search/advanced ──

const searchValues = z.array(z.string().max(200)).max(200).optional();

const advancedSearchFilters = z.object({
  status: searchValues,
  stage: searchValues,
  source: searchValues,
  industry: searchValues,
  priority: searchValues,
  dateFrom: dateString.optional().or(z.literal('')),
  dateTo: dateString.optional().or(z.literal('')),
  valueMin: numericLike.optional(),
  valueMax: numericLike.optional(),
  companyId: uuidIdSchema.optional().or(z.literal('')),
});

export const advancedSearchSchema = z.object({
  query: z.string().max(500).optional(),
  type: z.enum(['contacts', 'leads', 'deals', 'companies', 'tasks']).optional().default('contacts'),
  filters: z.union([
    advancedSearchFilters,
    // An empty list has always meant "no filters".
    z.array(z.unknown()).max(0).transform((): z.infer<typeof advancedSearchFilters> => ({})),
  ]).optional().default({}),
  page: positiveIntLike.optional().default(1),
  limit: positiveIntLike.optional().default(25),
});

// ── /api/tenant/segments ──

export const SEGMENT_ENTITY_INPUTS = ['contact', 'contacts', 'company', 'companies', 'lead', 'leads', 'deal', 'deals'] as const;

export const createSegmentSchema = z.object({
  name: z.string().trim().min(1, 'Segment name is required').max(200),
  entity_type: z.enum(SEGMENT_ENTITY_INPUTS).optional().default('contacts'),
  filters: z.record(z.string(), z.unknown()).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
});

export const enrollSegmentSchema = z.object({
  sequence_id: uuidIdSchema,
});

// ── PATCH /api/tenant/services/[id] ──

/** Money as the services form sends it; `''`/`null` clears the column. */
const serviceMoney = z.union([numericLike, z.literal(''), z.null()]).optional();
const serviceInt = z.union([z.number().int().min(0), z.string().trim().regex(/^\d*$/, 'must be a whole number'), z.null()]).optional();
const optionalUuidRef = z.union([uuidIdSchema, z.literal(''), z.null()]).optional();

export const updateServiceByIdSchema = z.object({
  name: z.string().trim().max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  category: z.string().max(100).nullable().optional(),
  pricingType: z.string().trim().max(50).optional(),
  unitPrice: serviceMoney,
  hourlyRate: serviceMoney,
  monthlyPrice: serviceMoney,
  yearlyPrice: serviceMoney,
  taxRate: serviceMoney,
  taxable: z.boolean().optional(),
  currency: z.string().trim().max(10).optional(),
  durationMinutes: serviceInt,
  durationHours: serviceInt,
  imageUrl: z.string().max(2048).nullable().optional(),
  tags: z.array(z.string().max(100)).max(100).optional(),
  isActive: z.boolean().optional(),
  contactId: optionalUuidRef,
  companyId: optionalUuidRef,
  expectedUpdatedAt,
});

// ── POST/PUT /api/tenant/sla ──

const SLA_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
const slaMinutes = z.number().int().positive().max(525600);

export const createSlaPolicySchema = z.object({
  name: z.string().trim().min(1, 'name and priority are required').max(200),
  priority: z.enum(SLA_PRIORITIES, { error: 'priority must be critical, high, medium, or low' }),
  responseTimeMinutes: slaMinutes.nullable().optional(),
  resolutionTimeMinutes: slaMinutes.nullable().optional(),
  escalationRules: z.array(z.unknown()).max(100).nullable().optional(),
});

export const updateSlaPolicySchema = z.object({
  id: uuidIdSchema,
  name: z.string().trim().min(1).max(200).optional(),
  priority: z.enum(SLA_PRIORITIES, { error: 'priority must be critical, high, medium, or low' }).optional(),
  responseTimeMinutes: slaMinutes.optional(),
  resolutionTimeMinutes: slaMinutes.optional(),
  escalationRules: z.array(z.unknown()).max(100).optional(),
  isActive: z.boolean().optional(),
  expectedUpdatedAt,
});
