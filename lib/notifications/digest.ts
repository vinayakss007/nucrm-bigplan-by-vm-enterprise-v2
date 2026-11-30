/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { channelEnabled, matrixFromPrefs } from './preferences';

export interface UnreadNotificationRow {
  userId: string;
  count: number;
  titles: string[];
  types: string[];
}

export interface DigestMember {
  userId: string;
  email: string;
  fullName: string | null;
  notificationPrefs: unknown;
}

export interface DigestRecipient {
  userId: string;
  email: string;
  name: string;
  count: number;
  link: string;
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch] ?? ch);
}

/**
 * Pure recipient selection for the notification digest (#4088): one email per
 * active member with unread notifications, none when the member disabled the
 * email channel for every unread type, none when there is nothing unread.
 */
export function buildDigestRecipients(
  rows: UnreadNotificationRow[],
  members: DigestMember[],
  appUrl: string,
): DigestRecipient[] {
  const byUser = new Map(rows.filter((r) => r.count > 0).map((r) => [r.userId, r]));
  const recipients: DigestRecipient[] = [];

  for (const member of members) {
    const row = byUser.get(member.userId);
    if (!row || !member.email) continue;

    const matrix = matrixFromPrefs(member.notificationPrefs);
    if (!row.types.some((type) => channelEnabled(matrix, type, 'email'))) continue;

    const link = `${appUrl.replace(/\/$/, '')}/tenant/notifications`;
    const name = member.fullName || 'there';
    const titles = row.titles.slice(0, 5).map((title) => `<li>${escapeHtml(title)}</li>`).join('');
    const plural = row.count === 1 ? 'notification' : 'notifications';

    recipients.push({
      userId: member.userId,
      email: member.email,
      name,
      count: row.count,
      link,
      subject: `You have ${row.count} unread ${plural} in NuCRM`,
      html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#374151">`
        + `<h2 style="margin-bottom:8px">Unread notifications</h2>`
        + `<p>Hi ${escapeHtml(name)}, you have ${row.count} unread ${plural}.</p>`
        + `<ul>${titles}</ul>`
        + `<p><a href="${escapeHtml(link)}">Open your notifications</a></p></div>`,
      text: `Hi ${name}, you have ${row.count} unread ${plural}. Open ${link}`,
    });
  }

  return recipients;
}
