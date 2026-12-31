/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Email Warm-Up Engine
 */

import { db } from '@/drizzle/db';
import { emailWarmupConfigs, emailWarmupPool, emailWarmupLogs } from '@/drizzle/schema';
import { tenants } from '@/drizzle/schema';
import { eq, and, sql, lt, asc, or } from 'drizzle-orm';
import { sendEmail } from '@/lib/email/service';
import { renderEmailLayout } from '@/lib/email/layout';

// ─── Warm-Up Email Templates ──────────────────────────────────────────────

/** Bounce rate threshold: pause warmup if bounce rate exceeds 5% */
export const WARMUP_BOUNCE_RATE_THRESHOLD = 0.05;

/** Calculate bounce rate as a decimal (0.0 - 1.0) */
export function calculateBounceRate(bounced: number, totalSent: number): number {
  if (totalSent <= 0) return 0;
  return bounced / totalSent;
}

const WARM_UP_SUBJECTS = [
  'Quick check-in',
  'Following up on our connection',
  'Great to connect!',
  'Touching base',
  'Catching up',
  'Hope you\'re doing well',
  'Quick question',
  'Checking in',
  'Wanted to reach out',
  'Thought of you',
];

const WARM_UP_BODIES = [
  `Hi {{name}},\n\nJust checking in — hope things are going well on your end.\n\nBest,\n{{sender}}`,
  `Hi {{name}},\n\nWanted to touch base and see how your week is going. Looking forward to staying in touch.\n\nCheers,\n{{sender}}`,
  `Hey {{name}},\n\nHope you're having a great week! Just reaching out to keep our connection warm.\n\nAll the best,\n{{sender}}`,
  `Hi {{name}},\n\nQuick note to say hello — hope everything's going well. Let's catch up soon!\n\nWarm regards,\n{{sender}}`,
  `Hi {{name}},\n\nJust a quick check-in. Hope work is going well and you're having a productive week.\n\nBest wishes,\n{{sender}}`,
];

// ─── Process Warm-Up Cron ─────────────────────────────────────────────────

export interface WarmUpResult {
  tenantsProcessed: number;
  emailsSent: number;
  errors: string[];
}

export async function processWarmUp(): Promise<WarmUpResult> {
  const result: WarmUpResult = { tenantsProcessed: 0, emailsSent: 0, errors: [] };

  try {
    // Get all active warm-up configs
    const configsWithSentToday = await db.select({
      config: emailWarmupConfigs,
      sentToday: sql<number>`COALESCE(SUM(CASE WHEN ${emailWarmupLogs.direction} = 'outbound'
        AND ${emailWarmupLogs.status} = 'sent'
        AND ${emailWarmupLogs.createdAt} >= CURRENT_DATE THEN 1 ELSE 0 END), 0)::int`,
      bouncesLast7Days: sql<number>`COALESCE(SUM(CASE WHEN ${emailWarmupLogs.direction} = 'outbound'
        AND ${emailWarmupLogs.status} = 'failed'
        AND ${emailWarmupLogs.createdAt} >= CURRENT_DATE - INTERVAL '7 days' THEN 1 ELSE 0 END), 0)::int`,
      sendsLast7Days: sql<number>`COALESCE(SUM(CASE WHEN ${emailWarmupLogs.direction} = 'outbound'
        AND ${emailWarmupLogs.status} = 'sent'
        AND ${emailWarmupLogs.createdAt} >= CURRENT_DATE - INTERVAL '7 days' THEN 1 ELSE 0 END), 0)::int`
    })
    .from(emailWarmupConfigs)
    .innerJoin(tenants, eq(tenants.id, emailWarmupConfigs.tenantId))
    .leftJoin(emailWarmupLogs, eq(emailWarmupLogs.configId, emailWarmupConfigs.id))
    .where(and(
      eq(emailWarmupConfigs.isActive, true),
      eq(tenants.status, 'active')
    ))
    .groupBy(emailWarmupConfigs.id);

    for (const { config, sentToday, bouncesLast7Days, sendsLast7Days } of configsWithSentToday) {
      try {
        // Defense-in-depth: check bounce rate before processing even if isActive is true
        const bounceRate = calculateBounceRate(bouncesLast7Days, sendsLast7Days);
        if (bounceRate > WARMUP_BOUNCE_RATE_THRESHOLD) {
          console.warn(
            `[email-warmup] CRITICAL: Bounce rate ${(bounceRate * 100).toFixed(1)}% exceeds ${WARMUP_BOUNCE_RATE_THRESHOLD * 100}% threshold for config ${config.id}. Pausing warmup.`
          );
          await db.update(emailWarmupConfigs)
            .set({ isActive: false })
            .where(eq(emailWarmupConfigs.id, config.id));
          result.errors.push(`Config ${config.id} paused: bounce rate ${(bounceRate * 100).toFixed(1)}% exceeds threshold`);
          continue;
        }

        // Check if daily limit reached
        if (sentToday >= (config.dailyLimitCurrent || 0)) {
          continue;
        }

        // Get available participants (not contacted today)
        const participants = await db.query.emailWarmupPool.findMany({
          where: and(
            eq(emailWarmupPool.configId, config.id),
            eq(emailWarmupPool.status, 'active'),
            or(
              sql`${emailWarmupPool.lastSentAt} IS NULL`,
              lt(emailWarmupPool.lastSentAt, sql`CURRENT_DATE`)
            )
          ),
          orderBy: [asc(emailWarmupPool.lastSentAt)],
          limit: (config.dailyLimitCurrent || 0) - sentToday
        });

        for (const participant of participants) {
          const subject = WARM_UP_SUBJECTS[Math.floor(Math.random() * WARM_UP_SUBJECTS.length)] ?? 'Check-in';
          const bodyTemplate = WARM_UP_BODIES[Math.floor(Math.random() * WARM_UP_BODIES.length)] ?? WARM_UP_BODIES[0]!;
          const body = bodyTemplate
            .replace('{{name}}', participant.participantName || 'there')
            .replace('{{sender}}', config.fromName || 'Team');

          // Create log entry
          const [log] = await db.insert(emailWarmupLogs)
            .values({
              configId: config.id,
              participantId: participant.id,
              direction: 'outbound',
              subject,
              body,
              status: 'pending'
            })
            .returning();

          if (!log) continue;

          try {
            // Send the warm-up email
            const sent = await sendEmail({
              to: participant.participantEmail, tenantId: config.tenantId,
              subject,
              html: renderEmailLayout({ bodyHtml: body.replace(/\n/g, '<br>') }),
              text: body,
            });

            // #3110: sendEmail reports a provider rejection as { success: false }
            // and does NOT throw (#2422/#3045), so the catch below never saw it and a
            // 429/bounce/invalid-address send was written as 'sent'. That is
            // load-bearing three times over: `sentToday` counts 'sent' rows (the
            // rejection burned the day's budget on mail that never left),
            // `bouncesLast7Days` counts 'failed' rows (the 5% pause could never trip
            // on a provider that is rejecting sends), and `lastSentAt` gates pool
            // eligibility (the participant lost the rest of the day). Book none of it.
            if (!sent.success) {
              const reason = sent.error ?? 'email provider rejected the warm-up send';
              await db.update(emailWarmupLogs)
                .set({ status: 'failed', errorMessage: reason })
                .where(eq(emailWarmupLogs.id, log.id))
                .catch(() => { /* best-effort, same as the handler below */ });
              result.errors.push(`Failed to send to ${participant.participantEmail}: ${reason}`);
              continue;
            }

            // Update log, pool, config atomically
            await db.transaction(async (tx) => {
              await tx.update(emailWarmupLogs)
                .set({ status: 'sent', sentAt: new Date() })
                .where(eq(emailWarmupLogs.id, log.id));

              await tx.update(emailWarmupPool)
                .set({ lastSentAt: new Date(), sentCount: sql`${emailWarmupPool.sentCount} + 1` })
                .where(eq(emailWarmupPool.id, participant.id));

              await tx.update(emailWarmupConfigs)
                .set({ totalSent: sql`${emailWarmupConfigs.totalSent} + 1`, lastWarmupAt: new Date() })
                .where(eq(emailWarmupConfigs.id, config.id));
            });

            result.emailsSent++;
  

          } catch (err: unknown) {
            const errMessage = err instanceof Error ? err.message : String(err);
            await db.transaction(async (tx) => {
              await tx.update(emailWarmupLogs)
                .set({ status: 'failed', errorMessage: errMessage })
                .where(eq(emailWarmupLogs.id, log.id));
            }).catch((_e) => { /* best-effort */ });
            result.errors.push(`Failed to send to ${participant.participantEmail}: ${errMessage}`);
          }
        }

        // Update daily limit based on ramp-up
        const startedAt = config.startedAt ? new Date(config.startedAt).getTime() : Date.now();
        const daysElapsed = Math.floor((Date.now() - startedAt) / 86400000);
        const newLimit = await calculateDailyLimit(config, daysElapsed);
        
        if (newLimit !== config.dailyLimitCurrent) {
          await db.update(emailWarmupConfigs)
            .set({ dailyLimitCurrent: newLimit })
            .where(eq(emailWarmupConfigs.id, config.id));
        }

        result.tenantsProcessed++;
 
 
      } catch (err: unknown) {
        result.errors.push(`Config ${config.id} error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
 
 
  } catch (err: unknown) {
    result.errors.push(`Global error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return result;
}

 
 
async function calculateDailyLimit(
  config: { dailyLimitStart?: number | null; dailyLimitMax?: number | null; rampUpDays?: number | null },
  daysElapsed: number
): Promise<number> {
  // Simple linear ramp-up if database function not available
  const start = config.dailyLimitStart || 5;
  const max = config.dailyLimitMax || 50;
  const rampDays = config.rampUpDays || 21;
  
  if (daysElapsed <= 0) return start;
  if (daysElapsed >= rampDays) return max;
  
  return Math.min(max, start + Math.floor((max - start) * (daysElapsed / rampDays)));
}

// ─── Record Reply (called when warm-up email is replied to) ───────────────

export async function recordWarmUpReply(logId: string): Promise<void> {
  const log = await db.query.emailWarmupLogs.findFirst({
    where: eq(emailWarmupLogs.id, logId)
  });
  
  if (!log) return;

  await db.transaction(async (tx) => {
    await tx.update(emailWarmupLogs)
       .set({ status: 'replied', repliedAt: new Date() })
       .where(eq(emailWarmupLogs.id, logId));

    await tx.update(emailWarmupConfigs)
      .set({ totalReplied: sql`${emailWarmupConfigs.totalReplied} + 1` })
      .where(eq(emailWarmupConfigs.id, log.configId));
      
    if (log.participantId) {
      await tx.update(emailWarmupPool)
        .set({ lastRepliedAt: new Date(), replyCount: sql`${emailWarmupPool.replyCount} + 1` })
        .where(eq(emailWarmupPool.id, log.participantId));
    }
  });
}

// ─── Get Warm-Up Stats ────────────────────────────────────────────────────

 
 
export async function getWarmUpStats(tenantId: string) {
  return await db.query.emailWarmupConfigs.findFirst({
    where: eq(emailWarmupConfigs.tenantId, tenantId)
  });
}
