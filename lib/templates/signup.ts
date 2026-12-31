/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Optional industry template chosen at signup. Kept out of
 * lib/auth/api-handlers.ts (500-line file-size guard). Nothing here may ever
 * fail a signup: an unknown slug or a failed apply just means the general
 * workspace with the default Sales Pipeline.
 */
import { resolveTemplate, type ResolvedTemplate } from '@/lib/templates/resolve';
import { applyTemplate } from '@/lib/templates/apply-template';
import type { RlsTransaction } from '@/lib/db/rls';
import { devLogger } from '@/lib/dev-logger';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { pipelines } from '@/drizzle/schema';

/** Marketing links use hyphens (fitness-wellness); resolveTemplate maps them to the slug. */
export async function resolveSignupTemplate(raw: string | undefined): Promise<ResolvedTemplate | null> {
  const slug = raw?.trim();
  if (!slug || slug === 'general') return null;
  return resolveTemplate(slug).catch(() => null);
}

/** Applies inside a savepoint; returns the applied slug or null. */
export async function applySignupTemplate(
  tx: { transaction: <T>(fn: (sp: unknown) => Promise<T>) => Promise<T> },
  tenantId: string,
  userId: string,
  template: ResolvedTemplate | null,
): Promise<string | null> {
  if (!template) return null;
  try {
    await tx.transaction(async (sp) => {
      const rtx = sp as RlsTransaction;
      await applyTemplate({ tenantId, actorUserId: userId, blueprint: template, tx: rtx });
      // The industry pipeline is the point of picking a template. Signup goes
      // straight to the dashboard now (no onboarding step to switch it), so a
      // real-estate workspace opened on the generic "Sales Pipeline". This is a
      // brand-new workspace with no deals, so flipping the default moves nothing.
      const primary = template.pipelines?.[0]?.name;
      if (primary) {
        const live = and(eq(pipelines.tenantId, tenantId), isNull(pipelines.deletedAt));
        const [target] = await rtx.select({ id: pipelines.id }).from(pipelines)
          .where(and(live, sql`lower(${pipelines.name}) = lower(${primary})`)).limit(1);
        // never leave the workspace without a default
        if (target) await rtx.update(pipelines).set({ isDefault: sql`${pipelines.id} = ${target.id}` }).where(live);
      }
    });
    return template.slug;
  } catch (err) {
    devLogger.error(err as Error, '[auth/signup] Template apply failed; continuing with general workspace');
    return null;
  }
}
