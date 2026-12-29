/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Every action the super-admin audit log records. Kept apart from the logger
 * (lib/audit/super-admin.ts, which re-exports it) so adding an action does not
 * grow the hash-chain module.
 */
export type SuperAdminAction =
  // Tenant Management
  | 'tenant.created'
  | 'tenant.suspended'
  | 'tenant.reactivated'
  | 'tenant.deleted'
  | 'tenant.plan_changed'
  | 'tenant.settings_changed'
  
  // User Management
  | 'user.impersonation_started'
  | 'user.impersonation_ended'
  | 'user.suspended'
  | 'user.reactivated'
  | 'user.deleted'
  | 'user.password_reset'
  
  // Permission Changes
  | 'role.created'
  | 'role.updated'
  | 'role.deleted'
  | 'permission.granted'
  | 'permission.revoked'
  
  // Billing
  | 'billing.overridden'
  | 'billing.credit_added'
  | 'billing.credit_removed'
  | 'subscription.cancelled'
  | 'subscription.plan_changed'
  
  // Data Access
  | 'data.exported'
  | 'data.imported'
  | 'data.updated'
  | 'data.deleted'
  | 'backup.requested'
  | 'backup.created'
  | 'backup.failed'
  | 'backup.deleted'
  | 'backup.restored'
  | 'restore.requested'
  | 'restore.executed'
  | 'restore.failed'
  // System
  | 'settings.changed'
  | 'settings.secrets_updated'
  | 'feature_flag.toggled'
  | 'api_key.created'
  | 'api_key.revoked'
  | 'login.success'
  | 'login.failed'
  | 'error.reported_to_github'
  | 'errors.batch_reported_to_github';
