/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The pure half of the scheduled-report access rules (finder2 #1): report
 * types, the permission each needs, and the recipient cap and filter. The
 * database and RBAC half is lib/reports/scheduled-report-access.ts.
 */
/** The report types the cron can deliver (chk_scheduled_reports_type, 0103). */
export const SCHEDULED_REPORT_TYPES = ['contacts', 'deals', 'tasks', 'companies'] as const;
export type ScheduledReportType = (typeof SCHEDULED_REPORT_TYPES)[number];

/**
 * The permission each type's interactive export checks. Tasks have no
 * `tasks.export` permission and no export route, so a tasks schedule needs
 * `reports.export` ("Download report data").
 */
export const SCHEDULED_REPORT_EXPORT_PERMISSION: Record<ScheduledReportType, string> = {
  contacts: 'contacts.export',
  deals: 'deals.export',
  tasks: 'reports.export',
  companies: 'companies.export',
};

/** The `view_all` permission the entity's list route scopes by. */
export const SCHEDULED_REPORT_VIEW_ALL_PERMISSION: Record<ScheduledReportType, string> = {
  contacts: 'contacts.view_all',
  deals: 'deals.view_all',
  tasks: 'tasks.view_all',
  companies: 'companies.view_all',
};

export const MAX_SCHEDULED_REPORT_RECIPIENTS = 20;

export function isScheduledReportType(type: unknown): type is ScheduledReportType {
  return typeof type === 'string' && (SCHEDULED_REPORT_TYPES as readonly string[]).includes(type);
}

/** Normalised form used to compare recipient addresses with member emails. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Split recipients into those that are active members and those that are not. */
export function partitionRecipients(
  recipients: readonly string[],
  memberEmails: ReadonlySet<string>,
): { allowed: string[]; rejected: string[] } {
  const allowed: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const raw of recipients) {
    const email = normalizeEmail(String(raw));
    if (!email || seen.has(email)) continue;
    seen.add(email);
    (memberEmails.has(email) ? allowed : rejected).push(email);
  }
  return { allowed, rejected };
}
