/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { withTenantContext, NO_USER_SENTINEL } from '@/lib/db/rls';
import { documents } from '@/drizzle/schema/documents';
import { tenants } from '@/drizzle/schema';
import { and, eq } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';
import { escapeHtml } from '@/lib/email/escape-html';
import { logError } from '@/lib/errors-server';

export interface SignerLink { email: string; name: string; url: string }

/**
 * Email each signer of a built-in (internal) signing request their link.
 * The request is stored as status 'sent' with a 'sent' event per signer, but
 * nothing was ever sent: the links were only shown to the admin to copy.
 * Never throws. Returns the emails of the signers whose message the provider accepted.
 */
export async function emailSignerLinks(tenantId: string, documentId: string, links: readonly SignerLink[]): Promise<string[]> {
  if (links.length === 0) return [];
  let docName = 'a document';
  let workspace = 'NuCRM';
  try {
    const [doc, tenant] = await withTenantContext(tenantId, NO_USER_SENTINEL, async (tx) => [
      (await tx.select({ name: documents.name }).from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId))).limit(1))[0],
      (await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1))[0],
    ] as const);
    if (doc?.name) docName = doc.name;
    if (tenant?.name) workspace = tenant.name;
  } catch (err) {
    void logError({ error: err, context: 'esignature signer email: lookup' });
  }

  const sent: string[] = [];
  for (const link of links) {
    const result = await sendEmail({
      to: link.email,
      subject: `${workspace} asks you to sign ${docName}`,
      html: renderEmailLayout({
        title: `${workspace} asks you to sign ${docName}`,
        brandName: workspace,
        bodyHtml: `<div style="max-width:520px;margin:0 auto;padding:32px">
          <p>Hi ${escapeHtml(link.name || 'there')},</p>
          <p>${escapeHtml(workspace)} has sent you <strong>${escapeHtml(docName)}</strong> to review and sign.</p>
          <a href="${escapeHtml(link.url)}" style="display:inline-block;background:#7c3aed;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600">Review and sign</a>
          <p style="color:#6b7280;font-size:13px;margin-top:16px">This link is personal to you. Do not forward it.</p>
        </div>`,
      }),
      text: `Hi ${link.name || 'there'},\n\n${workspace} has sent you "${docName}" to review and sign:\n${link.url}\n\nThis link is personal to you. Do not forward it.\n`,
    }).catch((err: unknown) => ({ success: false as const, error: err instanceof Error ? err.message : String(err) }));
    if (result.success) sent.push(link.email);
    else void logError({ error: new Error(`E-signature signer email rejected: ${result.error ?? 'provider failure'}`), context: 'esignature signer email' });
  }
  return sent;
}
