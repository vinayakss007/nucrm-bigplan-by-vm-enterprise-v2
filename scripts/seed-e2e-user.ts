#!/usr/bin/env tsx
import { users, tenants, tenantMembers, roles, sessions, pipelines, dealStages, contacts, deals } from '../drizzle/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { hashPassword, createToken, hashToken } from '../lib/auth/session';
import { withSecurityContext, type RlsTransaction } from '../lib/db/rls';
import { resolveSeedPassword } from './seed/credential';
import * as crypto from 'crypto';

const credential = resolveSeedPassword(process.env);
if (credential.error) {
  console.error(`[ERROR] ${credential.error}`);
  process.exit(1);
}
const PASSWORD = credential.password as string;

const EMAIL = 'superadmin@nucrm.com';
const STANDARD_STAGES = [
  { name: 'Lead', order: 0 },
  { name: 'Qualified', order: 1 },
  { name: 'Proposal', order: 2 },
  { name: 'Negotiation', order: 3 },
  { name: 'Won', order: 4 },
  { name: 'Lost', order: 5 },
];
const CONTACT_DATA = [
  { first: 'Alice', last: 'Johnson', email: 'alice@example.com', phone: '+1-555-0101', job: 'CEO', company: 'Acme Corp' },
  { first: 'Bob', last: 'Smith', email: 'bob@example.com', phone: '+1-555-0102', job: 'CTO', company: 'TechCo' },
  { first: 'Carol', last: 'Davis', email: 'carol@example.com', phone: '+1-555-0103', job: 'VP Sales', company: 'Globex' },
  { first: 'Dan', last: 'Wilson', email: 'dan@example.com', phone: '+1-555-0104', job: 'Marketing Director', company: 'Initech' },
  { first: 'Eve', last: 'Martin', email: 'eve@example.com', phone: '+1-555-0105', job: 'Product Manager', company: 'Umbrella' },
  { first: 'Frank', last: 'Lee', email: 'frank@example.com', phone: '+1-555-0106', job: 'Engineer', company: 'Stark Ind' },
  { first: 'Grace', last: 'Kim', email: 'grace@example.com', phone: '+1-555-0107', job: 'Designer', company: 'Pied Piper' },
  { first: 'Henry', last: 'Brown', email: 'henry@example.com', phone: '+1-555-0108', job: 'Founder', company: 'Dunder Mifflin' },
];
const DEAL_DATA = [
  { title: 'Acme Corp - Q3 Platform', amount: '50000', stageIdx: 0, contactIdx: 0 },
  { title: 'TechCo - Enterprise License', amount: '120000', stageIdx: 1, contactIdx: 1 },
  { title: 'Globex - Annual Renewal', amount: '75000', stageIdx: 2, contactIdx: 2 },
  { title: 'Initech - Consulting Package', amount: '25000', stageIdx: 3, contactIdx: 3 },
  { title: 'Umbrella - SaaS Subscription', amount: '90000', stageIdx: 4, contactIdx: 4 },
];

// users/tenants are FORCE ROW LEVEL SECURITY: an unarmed SELECT returns nothing, so
// this script re-created the same E2E identity on every run and reported "already
// exists" as false (#3280). Both steps run in the platform context.
async function ensureUserAndTenant(tx: RlsTransaction) {
  const existingUser = await tx.select().from(users).where(eq(users.email, EMAIL)).limit(1);

  if (existingUser.length > 0 && existingUser[0]) {
    const user = existingUser[0];
    // tenant_members is FORCE-RLS (user/tenant scoped): without the user's own context this lookup returns
    // nothing and a healthy existing E2E account is reported as "no tenant membership".
    await tx.execute(sql`SELECT set_config('app.current_user', ${user.id}, true)`);
    if (user.lastTenantId) await tx.execute(sql`SELECT set_config('app.current_tenant', ${user.lastTenantId}, true)`);
    const existingMembership = await tx.select()
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, user.id))
      .limit(1);

    if (existingMembership.length > 0 && existingMembership[0]) {
      return { userId: user.id, tenantId: existingMembership[0].tenantId, created: false };
    }
    return { userId: user.id, tenantId: null, created: false };
  }

  const userId = crypto.randomUUID();
  const tenantId = crypto.randomUUID();
  const passwordHash = await hashPassword(PASSWORD);

  await tx.insert(users).values({
    id: userId,
    email: EMAIL,
    passwordHash,
    fullName: 'Test Admin',
    isSuperAdmin: false,
    lastTenantId: tenantId,
  });

  await tx.insert(tenants).values({
    id: tenantId,
    name: 'E2E Test Workspace',
    slug: 'e2e-test-' + Date.now().toString(36),
    ownerId: userId,
    status: 'active',
  });

  // Everything below belongs to the tenant we just created. `roles`, `tenant_members`, `pipelines`... are
  // FORCE-RLS with `tenant_id = app.current_tenant` in WITH CHECK, and this transaction still carries
  // the bootstrap context, so without switching it the first tenant-scoped INSERT is rejected
  // ("new row violates row-level security policy for table roles") and the E2E suite cannot be seeded.
  await tx.execute(sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`);
  // `sessions` is user-scoped (sessions_user_own: user_id = app.current_user), so the session row inserted below
  // needs the new user as the acting user too.
  await tx.execute(sql`SELECT set_config('app.current_user', ${userId}, true)`);

  const [role] = await tx.select()
    .from(roles)
    .where(and(eq(roles.tenantId, tenantId), eq(roles.slug, 'admin'), isNull(roles.deletedAt)))
    .limit(1);

  // #3985: there is no DB trigger that creates roles on tenant insert — the
  // app creates them in the signup handler. This seed script bypasses signup,
  // so it must provision its own admin role (same shape as seed-fresh.ts).
  let adminRole = role;
  if (!adminRole) {
    const [inserted] = await tx.insert(roles).values({
      tenantId,
      slug: 'admin',
      name: 'Administrator',
      permissions: { all: true },
      isSystem: true,
    }).returning();
    if (!inserted) throw new Error('Failed to insert the E2E admin role');
    adminRole = inserted;
  }

  await tx.insert(tenantMembers).values({
    tenantId,
    userId,
    roleId: adminRole.id,
    roleSlug: 'admin',
    status: 'active',
    joinedAt: new Date(),
  });

  const token = await createToken(userId);
  const tokenHash = await hashToken(token);
  await tx.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  });

  return { userId, tenantId, created: true };
}

async function ensurePipelineAndStages(tx: RlsTransaction, tenantId: string) {
  let [pipeline] = await tx.select()
    .from(pipelines)
    .where(and(eq(pipelines.tenantId, tenantId), eq(pipelines.isDefault, true)))
    .limit(1);

  if (!pipeline) {
    const pipelineId = crypto.randomUUID();
    const [inserted] = await tx.insert(pipelines).values({
      id: pipelineId,
      tenantId,
      name: 'Default Sales Pipeline',
      description: 'Standard B2B sales pipeline',
      isDefault: true,
    }).returning();
    if (!inserted) throw new Error('Failed to insert pipeline');
    pipeline = inserted;
  }

  const existingStages = await tx.select()
    .from(dealStages)
    .where(eq(dealStages.pipelineId, pipeline.id));

  const existingNames = new Set(existingStages.map(s => s.name));
  const stageIds: Record<string, string> = {};

  for (const s of existingStages) {
    stageIds[s.name] = s.id;
  }

  for (const sd of STANDARD_STAGES) {
    if (!existingNames.has(sd.name)) {
      const sid = crypto.randomUUID();
      stageIds[sd.name] = sid;
      await tx.insert(dealStages).values({
        id: sid,
        pipelineId: pipeline.id,
        tenantId,
        name: sd.name,
        order: sd.order,
      });
    } else {
      const existingStageId = stageIds[sd.name];
      if (existingStageId) {
        await tx.update(dealStages)
          .set({ order: sd.order })
          .where(and(eq(dealStages.id, existingStageId), eq(dealStages.pipelineId, pipeline.id)));
      }
    }
  }

  return { pipelineId: pipeline.id, stageIds };
}

async function ensureContacts(tx: RlsTransaction, tenantId: string, userId: string) {
  const existingContacts = await tx.select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(eq(contacts.tenantId, tenantId));

  const existingEmails = new Set(existingContacts.map(c => c.email).filter(Boolean));
  const contactIds: string[] = existingContacts.map(c => c.id);

  for (const cd of CONTACT_DATA) {
    if (!existingEmails.has(cd.email)) {
      const cid = crypto.randomUUID();
      contactIds.push(cid);
      await tx.insert(contacts).values({
        id: cid,
        tenantId,
        firstName: cd.first,
        lastName: cd.last,
        email: cd.email,
        phone: cd.phone,
        jobTitle: cd.job,
        leadStatus: 'new',
        assignedTo: userId,
      });
    }
  }

  if (contactIds.length > 0) {
    const result = await tx.select({ id: contacts.id, email: contacts.email })
      .from(contacts)
      .where(eq(contacts.tenantId, tenantId));
    const emailToId = Object.fromEntries(result.filter(c => c.email).map(c => [c.email, c.id]));
    const orderedIds = CONTACT_DATA.map(cd => emailToId[cd.email]).filter(Boolean);
    return orderedIds.length > 0 ? orderedIds : result.map(c => c.id);
  }

  return contactIds;
}

async function ensureDeals(tx: RlsTransaction, tenantId: string, pipelineId: string, stageIds: Record<string, string>, contactIds: string[], userId: string) {
  const existingDeals = await tx.select({ id: deals.id, title: deals.title })
    .from(deals)
    .where(eq(deals.tenantId, tenantId));

  const existingTitles = new Set(existingDeals.map(d => d.title));

  for (const dd of DEAL_DATA) {
    if (!existingTitles.has(dd.title)) {
      const contactId = contactIds[dd.contactIdx];
      if (!contactId) continue;
      const stageDef = STANDARD_STAGES[dd.stageIdx];
      if (!stageDef) continue;
      const stageId = stageIds[stageDef.name];
      if (!stageId) continue;

      await tx.insert(deals).values({
        id: crypto.randomUUID(),
        tenantId,
        contactId,
        pipelineId,
        stageId,
        title: dd.title,
        amount: dd.amount,
        assignedTo: userId,
      });
    }
  }
}

async function main() {
  const { userId, tenantId, created } = await withSecurityContext(ensureUserAndTenant);

  if (!tenantId) {
    console.error('E2E user exists but has no tenant membership. Use --force to re-seed.');
    process.exit(1);
  }

  console.log(`E2E user: ${EMAIL} (${created ? 'created' : 'already exists'})`);

  const { pipelineId, stageIds } = await withSecurityContext((tx) => ensurePipelineAndStages(tx, tenantId));
  console.log(`Pipeline: ${pipelineId} with ${Object.keys(stageIds).length} stages`);

  // contacts/deals are FORCE-RLS (tenant_id = app.current_tenant): run them inside a transaction scoped to
  // the E2E tenant. The bare `db` handle has no tenant context and every INSERT was rejected.
  const { contactCount, dealCount } = await withSecurityContext(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`);
    await tx.execute(sql`SELECT set_config('app.current_user', ${userId}, true)`);
    const contactIds = await ensureContacts(tx, tenantId, userId);
    await ensureDeals(tx, tenantId, pipelineId, stageIds, contactIds, userId);
    const dealRows = await tx.select({ id: deals.id }).from(deals).where(eq(deals.tenantId, tenantId));
    return { contactCount: contactIds.length, dealCount: dealRows.length };
  });
  console.log(`Contacts: ${contactCount} total`);
  console.log(`Deals: ${dealCount} total`);

  console.log('E2E seed data ready!');
  console.log(`  Email:    ${EMAIL}`);
  console.log('  Password: $SEED_PASSWORD (not printed)');
}

main().catch(console.error);
