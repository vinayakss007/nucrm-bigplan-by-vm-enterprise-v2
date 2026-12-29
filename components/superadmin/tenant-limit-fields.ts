/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Per-tenant limit overrides shown in the super admin tenant editor. Each key
 * must be a field accepted by PATCH /api/superadmin/tenants/[id]/limits, which
 * rejects unknown keys.
 */
export const LIMIT_FIELDS: { key: string; label: string; unit?: string }[] = [
  { key: 'maxUsers', label: 'Users' },
  { key: 'maxContacts', label: 'Contacts' },
  { key: 'maxDeals', label: 'Deals' },
  { key: 'maxStorageBytes', label: 'Storage', unit: 'bytes' },
  { key: 'maxApiCallsPerDay', label: 'API Calls / Day' },
  { key: 'maxAiTokensPerDay', label: 'AI Tokens / Day' },
  { key: 'maxEmailsPerDay', label: 'Emails / Day' },
  { key: 'maxActiveAutomations', label: 'Active Automations' },
  { key: 'maxTickets', label: 'Tickets' },
  { key: 'maxForms', label: 'Forms' },
  { key: 'maxCustomFieldsPerEntity', label: 'Custom Fields / Entity' },
  // #5023: bulk data transfer caps (rows per import / export job).
  { key: 'importRowLimit', label: 'Import Rows / Job', unit: 'rows' },
  { key: 'exportRowLimit', label: 'Export Rows / Job', unit: 'rows' },
];
