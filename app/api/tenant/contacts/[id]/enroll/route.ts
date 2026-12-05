/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { updateContactSchema } from '@/lib/api/schemas';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { db } from '@/drizzle/db';
import { contacts, sequences, sequenceEnrollments } from '@/drizzle/schema';
import { eq, and, sql, isNull } from 'drizzle-orm';
import { rateLimitMutating } from '@/lib/api/mutating-rate-limit';
import { cancelOpenEnrollments, firstStepDueAt } from '@/lib/cron/sequence-steps';
import { withApiRoute } from '@/lib/api/with-api-route';
import { isEntityId } from '@/lib/id';
import { apiFail } from '@/lib/api/api-envelope';

export const POST = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    const deny = requirePerm(ctx, 'automations.manage');
    if (deny) return deny;
    
    const rawBody = await readJsonBody(req);
    const validated = validateBody(updateContactSchema, rawBody);
    if (validated instanceof NextResponse) return validated;
    const { sequence_id } = rawBody;
    if (!sequence_id) return NextResponse.json({ error: 'sequence_id required' }, { status: 400 });

    const contactId = (await params).id;
    if (!isEntityId(contactId)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // Verify contact belongs to this tenant
    const contact = await db.query.contacts.findFirst({
      where: and(
        eq(contacts.id, contactId),
        eq(contacts.tenantId, ctx.tenantId),
        sql`${contacts.deletedAt} IS NULL`
      ),
      columns: { id: true }
    });
    if (!contact) return NextResponse.json({ error: 'Contact not found' }, { status: 404 });

    // Verify sequence belongs to this tenant and is still live (#2392: a
    // tombstoned sequence must not accept new enrollments either)
    const seq = await db.query.sequences.findFirst({
      where: and(
        eq(sequences.id, sequence_id),
        eq(sequences.tenantId, ctx.tenantId),
        eq(sequences.status, 'active'),
        isNull(sequences.deletedAt)
      ),
      columns: { id: true }
    });
    if (!seq) return NextResponse.json({ error: 'Sequence not found or inactive' }, { status: 404 });

    // #2793 / #2772: the wait before step 1, from the shared helper the other
    // five writers use and the cron's own scheduler mirrors.
    const nextStepAt = await firstStepDueAt(db, ctx.tenantId, sequence_id);

    // Upsert enrollment + increment enroll count atomically
    const [enrollment] = await db.transaction(async (tx) => {
      // #3193: the id is minted here rather than left to `defaultRandom()` because
      // the two outcomes of the upsert — INSERT and ON CONFLICT DO UPDATE — are
      // otherwise indistinguishable in the RETURNING row, and only the first one
      // makes the table grow. `id` is deliberately absent from the `set` below, so
      // the conflict branch hands back the row it found under that row's own id:
      // an id that is not the one generated here is proof no enrollment was
      // created. A pre-read cannot say that — two racing requests would each find
      // no active row and each count, while #2740's partial unique index lets only
      // one of them insert.
      const newEnrollmentId = crypto.randomUUID();
      const [e] = await tx.insert(sequenceEnrollments)
        .values({
          id: newEnrollmentId,
          tenantId: ctx.tenantId,
          sequenceId: sequence_id,
          contactId: contactId,
          currentStep: 1,
          status: 'active',
          nextStepAt: nextStepAt,
          enrolledAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [sequenceEnrollments.sequenceId, sequenceEnrollments.contactId],
          // #2740 / migration 0130: `sequence_enrollments_seq_contact_active_unique` is a PARTIAL
          // index, and Postgres cannot infer one from the conflict columns alone — the statement
          // has to restate the predicate or it is rejected with 42P10 before it runs, which is
          // exactly how this route 500s today. Same reason `targetWhere` sits on every
          // platform_settings upsert (tests/unit/platform-settings-upsert-predicate.test.ts).
          targetWhere: sql`${sequenceEnrollments.status} = 'active' AND ${sequenceEnrollments.deletedAt} IS NULL`,
          set: {
            status: 'active',
            currentStep: 1,
            nextStepAt: nextStepAt,
            enrolledAt: new Date(),
            updatedAt: new Date(),
          }
        })
        .returning();

      // #3193: bump only when this statement actually created the row. The column
      // counts enrollment rows — the other four writers (`sequences/[id]`, the contacts
      // and leads bulk routes, `lib/automation/engine.ts`) each add the number of rows
      // their insert actually returned — so the unconditional `+ 1` here made a
      // double-clicked enroll button, or an automation re-enrolling a contact that was
      // already active, raise a number no cancel path ever lowers
      // (`cancelOpenEnrollments` only moves `status`). COALESCE matches those four: the
      // column is nullable and `NULL + 1` is NULL, which would freeze the tally at
      // nothing for the rest of the row's life.
      if (e && e.id === newEnrollmentId) {
        await tx.update(sequences)
          .set({ enrollCount: sql`COALESCE(${sequences.enrollCount}, 0) + 1` })
          .where(eq(sequences.id, sequence_id));
      }

      return [e];
    });

    return NextResponse.json({ data: enrollment }, { status: 201 });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});

export const DELETE = withApiRoute(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  try {
  const limited = await rateLimitMutating(req, 'contacts', 'delete');
  if (limited) return limited;
    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;
    
    const rawDelBody = await readJsonBody(req);
    const delValidated = validateBody(updateContactSchema, rawDelBody);
    if (delValidated instanceof NextResponse) return delValidated;
    const { sequence_id } = rawDelBody;
    if (!sequence_id) return NextResponse.json({ error: 'sequence_id required' }, { status: 400 });

    const contactId = (await params).id;
    if (!isEntityId(contactId)) return NextResponse.json(apiFail('NOT_FOUND', 'Not found'), { status: 404 });

    // #2392: cancel the open enrollment and the step logs waiting on it, scoped
    // to status 'active' so finished history is never rewritten to 'cancelled'.
    const cancelledEnrollments = await db.transaction((tx) => cancelOpenEnrollments(
      tx,
      ctx.tenantId,
      { contactId, sequenceId: sequence_id },
    ));

    return NextResponse.json({ ok: true, cancelledEnrollments });
 
 
  } catch (err) { 
    return apiError(err); 
  }
});
