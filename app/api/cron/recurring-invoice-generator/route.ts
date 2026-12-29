/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Recurring Invoice Generator — runs daily (#1631)
 *
 * Finds active recurring invoices whose `nextBillingDate` is due (<= today) and
 * spawns the next invoice in the series:
 *   - clones the source invoice's header (amounts, tax, discount, currency,
 *     contact/company/deal links, notes, terms)
 *   - clones its line items verbatim
 *   - generates a fresh, gap-free invoice number using the same per-tenant
 *     `FOR UPDATE` + MAX(sequence) scheme as the manual create route (#1462)
 *   - links the new invoice to the series via `parentInvoiceId` (points at the
 *     series ROOT so the whole series is discoverable from one id)
 *   - advances the source invoice's `nextBillingDate` by its frequency
 *
 * Idempotency: a distributed lock guards against overlapping runs, and the
 * advance of `nextBillingDate` in the SAME transaction that inserts the new
 * invoice means a due invoice is picked up exactly once per period — a re-run
 * on the same day no longer sees it as due.
 *
 * The spawned invoice is `isRecurring = false` (it is a concrete issued
 * invoice, not itself a template); the source row remains the recurring
 * template and keeps advancing.
 */
import { verifyCronSecret } from '@/lib/auth/cron';
import { instrumentCronRun, refuseIfCronLockHeld } from '@/lib/cron/cron-lock';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/drizzle/db';
import { invoices, invoiceLineItems } from '@/drizzle/schema';
import { eq, and, isNull, lte, ne, sql, inArray } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import { sweepTenants } from '@/lib/cron/tenant-scope';
import { addCalendarMonths, anchorDayOf, utcDateStamp } from '@/lib/billing/recurrence-date';
import { apiFail } from '@/lib/api/api-envelope';

const MAX_NUMBER_RETRIES = 3;

/**
 * Advance a yyyy-mm-dd date string by one recurring period (#2429).
 *
 * Day-based cadences are plain day addition and were always correct. Month-based
 * ones were `setUTCMonth`/`setUTCFullYear`, which ROLL an overflowing day forward
 * instead of clamping it: 2026-01-31 + 1 month gave 2026-03-03. That is late for
 * the period being billed and, worse, permanent — the 3rd then reads as the
 * customer's billing day, so a month-end retainer drifted to the 3rd of every
 * month and never came back. Hence the period is computed from the series'
 * `anchorDay` rather than from the day currently stored.
 *
 * Unknown or missing frequencies fall back to monthly (the most common billing
 * cadence) so a misconfigured row still advances rather than regenerating every
 * day.
 */
function advanceDate(fromISO: string, frequency: string | null, anchorDay: number): string {
  const freq = (frequency || 'monthly').toLowerCase();
  switch (freq) {
    case 'daily':
    case 'weekly':
    case 'biweekly': {
      const days = freq === 'weekly' ? 7 : freq === 'biweekly' ? 14 : 1;
      const d = new Date(`${fromISO}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    }
    case 'quarterly':
      return addCalendarMonths(fromISO, 3, anchorDay);
    case 'semiannual':
    case 'semi-annual':
    case 'biannual':
      return addCalendarMonths(fromISO, 6, anchorDay);
    case 'yearly':
    case 'annual':
      return addCalendarMonths(fromISO, 12, anchorDay);
    case 'monthly':
    default:
      return addCalendarMonths(fromISO, 1, anchorDay);
  }
}

/**
 * The day-of-month a template's series is anchored to. Recorded on the template
 * the first time this job advances it (`metadata.billing_anchor_day`) so later
 * runs can still tell a month-end customer from one who genuinely bills on the
 * 28th. Rows written before #2429 have no stored anchor and take the day of their
 * current `nextBillingDate`, which preserves whatever date they are on today
 * rather than jumping them.
 */
function anchorDayFor(template: {
  metadata: unknown;
  nextBillingDate: string | null;
}, fallbackDay: number): number {
  const stored = (template.metadata as Record<string, unknown> | null)?.billing_anchor_day;
  if (typeof stored === 'number' && Number.isInteger(stored) && stored >= 1 && stored <= 31) {
    return stored;
  }
  return anchorDayOf(template.nextBillingDate, fallbackDay);
}

async function cronRouteHandler(request: NextRequest) {
  if (!await verifyCronSecret(request, { job: 'recurring-invoice-generator' })) {
    return NextResponse.json(apiFail('UNAUTHORIZED', 'Unauthorized'), { status: 401 });
  }

  // Distributed dedup guard: skip when another scheduler instance already fired
  // this job within its interval.
  const refusal = await refuseIfCronLockHeld('cron:recurring-invoice-generator', 3600);
  if (refusal) return refusal;

  try {
    // The due cutoff is a UTC calendar day. The previous form was local midnight
    // read back through `toISOString()`, which is the PREVIOUS UTC day on a
    // host east of Greenwich (TZ=Asia/Kolkata: 00:00 local -> `T18:30Z`), so
    // every template looked one day less due than it was. Everything else here
    // is already UTC (`advanceDate`, the issue->due gap), so this keeps the file
    // consistent and makes the cutoff independent of the host timezone.
    const todayStr = utcDateStamp();

    let due = 0;
    let generated = 0;
    let alreadyBilledCount = 0;
    const errors: Array<{ invoiceId: string; error: string }> = [];

    // `invoices` and `invoice_line_items` each carry one policy, tenant_isolation,
    // with USING
    //   tenant_id IS NULL OR tenant_id = current_setting('app.current_tenant')::uuid
    // and no super-admin branch. Run unscoped, the due-template SELECT matched zero
    // rows and this job still answered ok:true — see lib/cron/tenant-scope.ts. The
    // whole pipeline therefore runs once per tenant inside that tenant's own RLS
    // context, and every query additionally filters on tenantId: the sweep owns the
    // context, the explicit filter documents and bounds the intent.
    const sweep = await sweepTenants('cron/recurring-invoice-generator', async (tenantId) => {
      // Templates due for generation: recurring, active (not cancelled), not
      // soft-deleted, with a due next-billing date on or before today.
      const dueTemplates = await db
        .select({
          // 23 of `invoices`' 42 columns (measured via getTableColumns): the clone
          // recipe, the schedule advance and #2429's anchor read. Everything else
          // — paidAt, paymentReference, sentReminder, the audit stamps — has no
          // reader here, so it never enters this job's scope.
          id: invoices.id,
          contactId: invoices.contactId,
          companyId: invoices.companyId,
          dealId: invoices.dealId,
          title: invoices.title,
          issueDate: invoices.issueDate,
          dueDate: invoices.dueDate,
          subtotal: invoices.subtotal,
          discountType: invoices.discountType,
          discountValue: invoices.discountValue,
          discountAmount: invoices.discountAmount,
          taxAmount: invoices.taxAmount,
          taxRate: invoices.taxRate,
          totalAmount: invoices.totalAmount,
          currency: invoices.currency,
          notes: invoices.notes,
          terms: invoices.terms,
          footer: invoices.footer,
          recurringFrequency: invoices.recurringFrequency,
          nextBillingDate: invoices.nextBillingDate,
          parentInvoiceId: invoices.parentInvoiceId,
          metadata: invoices.metadata,
          createdBy: invoices.createdBy,
        })
        .from(invoices)
        .where(and(
          eq(invoices.tenantId, tenantId),
          eq(invoices.isRecurring, true),
          isNull(invoices.deletedAt),
          ne(invoices.status, 'cancelled'),
          sql`${invoices.nextBillingDate} IS NOT NULL`,
          lte(invoices.nextBillingDate, todayStr),
        ));

      due += dueTemplates.length;
      if (dueTemplates.length === 0) return;

      // Batch: line items for this tenant's due templates in one query (was one
      // fetch per template). Per-template transactions below stay serial per tenant
      // for invoice-number correctness (#1462) — only the reads are batched.
      const templateIds = dueTemplates.map(t => t.id);
      const allItems = await db
        .select({
          invoiceId: invoiceLineItems.invoiceId,
          productId: invoiceLineItems.productId,
          serviceId: invoiceLineItems.serviceId,
          description: invoiceLineItems.description,
          itemType: invoiceLineItems.itemType,
          quantity: invoiceLineItems.quantity,
          unitPrice: invoiceLineItems.unitPrice,
          discountType: invoiceLineItems.discountType,
          discountValue: invoiceLineItems.discountValue,
          discountAmount: invoiceLineItems.discountAmount,
          taxRate: invoiceLineItems.taxRate,
          taxAmount: invoiceLineItems.taxAmount,
          total: invoiceLineItems.total,
          sortOrder: invoiceLineItems.sortOrder,
        })
        .from(invoiceLineItems)
        .where(and(
          eq(invoiceLineItems.tenantId, tenantId),
          inArray(invoiceLineItems.invoiceId, templateIds),
        ))
        .orderBy(invoiceLineItems.sortOrder);
      const itemsByTemplate = new Map<string, typeof allItems>();
      for (const it of allItems) {
        const list = itemsByTemplate.get(it.invoiceId);
        if (list) list.push(it);
        else itemsByTemplate.set(it.invoiceId, [it]);
      }

      for (const template of dueTemplates) {
        try {
          // Line items to clone for this template (prefetched above).
          const items = itemsByTemplate.get(template.id) ?? [];

          // The series root: point every child at the top of the series so the
          // whole chain is reachable from one id. If the template is itself a
          // child, reuse its parent; otherwise the template IS the root.
          const seriesRootId = template.parentInvoiceId ?? template.id;

          // #2429 — the day-of-month this series bills on, resolved once per
          // template so the advanced date and the stored anchor cannot disagree.
          const anchorDay = anchorDayFor(template, anchorDayOf(todayStr));

          // Derive the new dates from the period being billed.
          const issueDate = todayStr;
          // Preserve the original issue->due gap (in days) if both existed;
          // otherwise leave due date null.
          let dueDate: string | null = null;
          if (template.dueDate && template.issueDate) {
            const gapMs =
              new Date(`${template.dueDate}T00:00:00Z`).getTime() -
              new Date(`${template.issueDate}T00:00:00Z`).getTime();
            const gapDays = Math.max(0, Math.round(gapMs / 86_400_000));
            const nextDue = new Date(`${issueDate}T00:00:00Z`);
            nextDue.setUTCDate(nextDue.getUTCDate() + gapDays);
            dueDate = nextDue.toISOString().split('T')[0]!;
          }

          let alreadyBilled = false;
          for (let attempt = 0; attempt < MAX_NUMBER_RETRIES; attempt++) {
            try {
              await db.transaction(async (tx) => {
                // Serialize invoice-number generation for this tenant (#1462).
                // `tenants` carries tenants_read_all USING true, so this row is
                // visible — and lockable — in the tenant's own context.
                await tx.execute(sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`);

                // The template was read before this transaction. Re-read its schedule under the lock: if another
                // run (or a retry) already billed this period, nextBillingDate has moved and billing again would
                // send the customer a duplicate invoice and skip a period. Skip instead.
                const [current] = await tx.select({ nextBillingDate: invoices.nextBillingDate, isRecurring: invoices.isRecurring })
                  .from(invoices).where(and(eq(invoices.id, template.id), eq(invoices.tenantId, tenantId))).for('update');
                if (!current?.isRecurring || current.nextBillingDate !== template.nextBillingDate) { alreadyBilled = true; return; }

                const [maxRow] = await tx
                  .select({
                    // MAX over the indexed invoice_number column lets Postgres
                    // take a loose index scan; the old regex CASE forced a full
                    // scan of every invoice on every template (#4066). Numbers
                    // are zero-padded, so lexicographic MAX is numeric MAX.
                    maxNum: sql<number>`COALESCE(CAST(SUBSTRING(MAX(${invoices.invoiceNumber}) FROM 5) AS integer), 0)`,
                  })
                  .from(invoices)
                  .where(eq(invoices.tenantId, tenantId));

                const seq = ((maxRow?.maxNum as number) ?? 0) + 1;
                const invoiceNumber = `INV-${String(seq).padStart(5, '0')}`;

                const [child] = await tx
                  .insert(invoices)
                  .values({
                    tenantId,
                    contactId: template.contactId,
                    companyId: template.companyId,
                    dealId: template.dealId,
                    invoiceNumber,
                    title: template.title,
                    status: 'draft',
                    issueDate,
                    dueDate,
                    subtotal: template.subtotal,
                    discountType: template.discountType,
                    discountValue: template.discountValue,
                    discountAmount: template.discountAmount,
                    taxAmount: template.taxAmount,
                    taxRate: template.taxRate,
                    totalAmount: template.totalAmount,
                    amountPaid: '0',
                    balanceDue: template.totalAmount,
                    currency: template.currency,
                    notes: template.notes,
                    terms: template.terms,
                    footer: template.footer,
                    // The spawned invoice is a concrete issued invoice, not a
                    // template — it does not itself recur.
                    isRecurring: false,
                    parentInvoiceId: seriesRootId,
                    createdBy: template.createdBy,
                    metadata: {
                      generated_by: 'recurring-invoice-generator',
                      source_invoice_id: template.id,
                      billing_period: todayStr,
                    },
                  } as typeof invoices.$inferInsert)
                  // `child` is only ever read for its id (the line items hang off
                  // it); the other 41 columns are already known from `template`.
                  .returning({ id: invoices.id });

                if (!child) throw new Error('Failed to create recurring invoice');

                if (items.length) {
                  await tx.insert(invoiceLineItems).values(
                    items.map((it) => ({
                      tenantId,
                      invoiceId: child.id,
                      productId: it.productId,
                      serviceId: it.serviceId,
                      description: it.description,
                      itemType: it.itemType,
                      quantity: it.quantity,
                      unitPrice: it.unitPrice,
                      discountType: it.discountType,
                      discountValue: it.discountValue,
                      discountAmount: it.discountAmount,
                      taxRate: it.taxRate,
                      taxAmount: it.taxAmount,
                      total: it.total,
                      sortOrder: it.sortOrder,
                    })) as (typeof invoiceLineItems.$inferInsert)[],
                  );
                }

                // Advance the template's schedule IN THE SAME TRANSACTION so the
                // generation + schedule bump commit atomically — a same-day re-run
                // won't see this template as due again.
                const nextDate = advanceDate(
                  template.nextBillingDate ?? todayStr,
                  template.recurringFrequency,
                  anchorDay,
                );
                await tx
                  .update(invoices)
                  .set({
                    nextBillingDate: nextDate,
                    // jsonb_set rather than a read-modify-write of the whole
                    // column, so a seller's own metadata keys are never dropped
                    // by this job. Idempotent: the anchor is read before it is
                    // written, so re-running stores the same value.
                    metadata: sql`jsonb_set(${invoices.metadata}, '{billing_anchor_day}', to_jsonb(${anchorDay}::int), true)`,
                    updatedAt: new Date(),
                  })
                  .where(and(eq(invoices.id, template.id), eq(invoices.tenantId, tenantId)));
              });
              break; // success
            } catch (err: unknown) {
              const isUniqueViolation =
                err instanceof Error &&
                ((err as { code?: string }).code === '23505' || err.message.includes('unique'));
              if (isUniqueViolation && attempt < MAX_NUMBER_RETRIES - 1) continue;
              throw err;
            }
          }

          if (alreadyBilled) alreadyBilledCount++; else generated++;
        } catch (err) {
          errors.push({
            invoiceId: template.id,
            error: err instanceof Error ? err.message : String(err),
          });
          await logError({
            error: err,
            context: 'cron/recurring-invoice-generator: failed for one template',
            tenantId,
            metadata: { sourceInvoiceId: template.id },
          });
        }
      }
    });

    logger.info('[cron/recurring-invoice-generator] run complete', {
      due,
      generated,
      already_billed: alreadyBilledCount,
      failed: errors.length,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
    });

    return NextResponse.json({
      // A tenant whose body threw means part of the fleet went ungenerated —
      // that is not a green run. Per-template failures stay in failed/errors.
      ok: sweep.failed.length === 0,
      due,
      generated,
      already_billed: alreadyBilledCount,
      failed: errors.length,
      errors,
      tenants_checked: sweep.visited,
      tenants_skipped: sweep.skipped.length,
      tenants_failed: sweep.failed.length,
    });
  } catch (err) {
    void logError({ error: err, context: 'cron/recurring-invoice-generator' });
    return apiError(err);
  }
}

// #3410: every attempt — run, failure, or lock-refusal — lands in cron_runs.
export const POST = instrumentCronRun('recurring-invoice-generator', cronRouteHandler);
