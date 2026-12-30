/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
// Request-body schemas for platform, auth and super-admin routes that read a
// body without Zod before #5308. Each schema mirrors the fields its handler
// actually reads; checks the handler already performs with a specific message
// (unknown flag, weak password, "Missing client credentials") stay in the
// handler so their responses are unchanged.
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

// ── app/api/admin/flags ──
export const flagOverrideBodySchema = z.object({
  key: z.string().min(1).max(100),
  enabled: z.boolean(),
  tenantIds: z.array(uuidIdSchema).max(1000).optional(),
  userIds: z.array(uuidIdSchema).max(1000).optional(),
  percentage: z.number().min(0).max(100).optional(),
});

// ── app/api/auth/oauth/{token,revoke} (form-encoded, RFC 6749 / RFC 7009) ──
// Fields are optional here because the handlers answer a missing credential or
// code with their own RFC-shaped `invalid_request`; the schema only rejects
// values that are not strings (a file part) or are absurdly long.
const oauthParam = (max: number) => z.string().max(max).optional();
export const oauthTokenFormSchema = z.object({
  grant_type: oauthParam(64),
  code: oauthParam(512),
  client_id: oauthParam(255),
  client_secret: oauthParam(512),
  refresh_token: oauthParam(512),
  redirect_uri: oauthParam(2048),
});
export type OAuthTokenForm = z.infer<typeof oauthTokenFormSchema>;
export const oauthRevokeFormSchema = z.object({
  token: oauthParam(512),
  token_type_hint: oauthParam(64),
  client_id: oauthParam(255),
  client_secret: oauthParam(512),
});
export type OAuthRevokeForm = z.infer<typeof oauthRevokeFormSchema>;

// ── app/api/auth/sso/[provider] POST (IdP callback) ──
export const ssoCallbackBodySchema = z.object({
  tenant_id: uuidIdSchema.optional(),
  state: z.string().max(1024).optional(),
  code: z.string().max(4096).optional(),
  // A base64 SAML assertion; readJsonBody already caps the whole body at 1 MB.
  SAMLResponse: z.string().max(1_000_000).optional(),
});

// ── app/api/emergency/recover ──
// The 12-character password minimum stays in the handler: it answers a weak
// password with the same generic 200 as a wrong key, which a schema 400 would
// turn into an oracle.
export const emergencyRecoverBodySchema = z.object({
  emergency_key: z.string().max(1024).optional(),
  email: z.string().max(320).optional(),
  new_password: z.string().max(1024).optional(),
  disable_2fa: z.boolean().optional().default(false),
});

// ── app/api/public/kb/articles/[id] POST ──
export const kbArticleFeedbackBodySchema = z.object({
  action: z.enum(['helpful', 'not_helpful']),
});

// ── app/api/public/sign/[token] POST ──
export const publicSignActionBodySchema = z.object({
  action: z.enum(['sign', 'decline']),
  signature: z.string().max(200).optional(),
});

// ── app/api/superadmin/cron ──
export const SUPERADMIN_CRON_JOBS = ['backup-health', 'usage-snapshot', 'cleanup'] as const;
export const superadminCronBodySchema = z.object({
  job: z.enum(SUPERADMIN_CRON_JOBS),
});

// ── app/api/superadmin/impersonate ──
export const impersonateBodySchema = z.object({
  tenantId: uuidIdSchema,
  // Absent, null or '' all mean "the tenant's first active member".
  userId: z.union([uuidIdSchema, z.literal(''), z.null()]).optional(),
  reason: z.string().max(1000).nullable().optional(),
});

// ── app/api/superadmin/plans/[id]/offerings PUT ──
export const planOfferingsBodySchema = z.object({
  // The 100-item cap is checked in the handler (BATCH_TOO_LARGE).
  offerings: z.array(z.object({
    module_id: z.string().min(1).max(100),
    enabled: z.boolean(),
    price: z.number().finite().min(0).nullable().optional(),
  })),
  expectedUpdatedAt: z.string().max(64).optional(),
  _updated_at: z.string().max(64).optional(),
  id: z.string().max(100).nullable().optional(),
});

// ── app/api/superadmin/selective-restore/backups POST (multipart) ──
export const selectiveRestoreUploadFormSchema = z.object({
  file: z.instanceof(File),
  backup_type: z.string().max(50).optional(),
});

// ── app/api/superadmin/tenant-settings PATCH ──
const settingsSubtree = z.record(z.string(), z.unknown()).nullable().optional();
export const tenantSettingsPatchBodySchema = z.object({
  tenant_id: uuidIdSchema,
  // Only these four sub-trees are merged; other keys were always ignored.
  settings: z.object({
    localization: settingsSubtree,
    login_policy: settingsSubtree,
    picklists: settingsSubtree,
    user_defaults: settingsSubtree,
  }),
  expectedUpdatedAt: z.string().max(64).optional(),
});

// ── app/api/superadmin/tenants/[id]/limits PATCH ──
// A limit value is a number, a numeric string from a form input, or
// null / '' / 'null' to clear the override; the handler range-checks it.
const limitValue = z.union([z.number(), z.string().max(32), z.null()]).optional();
export const tenantLimitsPatchBodySchema = z.object({
  maxUsers: limitValue,
  maxContacts: limitValue,
  maxDeals: limitValue,
  maxStorageBytes: limitValue,
  maxApiCallsPerDay: limitValue,
  maxAiTokensPerDay: limitValue,
  maxEmailsPerDay: limitValue,
  maxActiveAutomations: limitValue,
  maxTickets: limitValue,
  maxForms: limitValue,
  maxCustomFieldsPerEntity: limitValue,
  maxFileUploadBytes: limitValue,
  importRowLimit: limitValue,
  exportRowLimit: limitValue,
  expectedUpdatedAt: z.string().max(64).optional(),
  _updated_at: z.string().max(64).optional(),
// passthrough: unknown keys are kept so the handler's own check can name them
// in its "Unknown limit field(s)" 400, which the admin panel shows verbatim.
}).passthrough();
