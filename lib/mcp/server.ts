/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Built-in NuCRM MCP Server (Stateless Streamable HTTP).
 *
 * Exposes tenant-scoped CRM tools over Model Context Protocol using the caller's
 * authenticated AuthContext (Bearer `ak_` API key or logged-in session).
 * Every database read/write executes inside `withTenantContext` so PostgreSQL
 * RLS and RBAC permissions are strictly enforced.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { and, desc, eq, ilike, isNull, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, deals, dealStages, leads, tasks, tenantModules, tenants } from '@/drizzle/schema';
import { escapeLike } from '@/lib/api/sanitize-like';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { withTenantContext } from '@/lib/db/rls';
import { ownerListScope, resolveRecordActor, type OwnedEntity } from '@/lib/api/record-access';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { uuidIdSchema } from '@/lib/validation/uuid';
import { registerAiTools } from './ai-tools';

const MAX_LIST_LIMIT = 50;
const DEFAULT_LIST_LIMIT = 20;

export interface McpToolSummary {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  permission: string | null;
  apiScope: string | null;
  sampleArgs: Record<string, unknown>;
}

export const MCP_TOOL_CATALOG: McpToolSummary[] = [
  {
    name: 'crm_workspace_info',
    title: 'Workspace Info',
    description: 'Get current workspace details, authenticated user, and active modules.',
    readOnly: true,
    permission: null,
    apiScope: null,
    sampleArgs: {},
  },
  {
    name: 'crm_contacts_list',
    title: 'List Contacts',
    description: 'Search or list CRM contacts in this workspace.',
    readOnly: true,
    permission: 'contacts.view',
    apiScope: 'contacts:read',
    sampleArgs: { limit: 10, q: '' },
  },
  {
    name: 'crm_leads_list',
    title: 'List Leads',
    description: 'Search or list CRM leads, optionally filtered by status.',
    readOnly: true,
    permission: 'leads.view',
    apiScope: 'leads:read',
    sampleArgs: { limit: 10 },
  },
  {
    name: 'crm_deals_list',
    title: 'List Deals',
    description: 'Search or list CRM deals with stage and value.',
    readOnly: true,
    permission: 'deals.view',
    apiScope: 'deals:read',
    sampleArgs: { limit: 10 },
  },
  {
    name: 'crm_tasks_list',
    title: 'List Tasks',
    description: 'List CRM tasks filtered by completion status or priority.',
    readOnly: true,
    permission: 'tasks.view',
    apiScope: 'tasks:read',
    sampleArgs: { completed: false, limit: 10 },
  },
  {
    name: 'crm_task_create',
    title: 'Create Task',
    description: 'Create a follow-up task in this workspace.',
    readOnly: false,
    permission: 'tasks.create',
    apiScope: 'tasks:write',
    sampleArgs: { title: 'Follow up with lead', priority: 'medium' },
  },
  {
    name: 'crm_ai_summarize',
    title: 'AI Summarize Record',
    description: 'Summarize a contact or deal with the workspace AI; deterministic fallback when AI is unavailable.',
    readOnly: true,
    permission: 'ai.use',
    apiScope: 'ai:use',
    sampleArgs: { entity_type: 'contact', entity_id: '00000000-0000-4000-8000-000000000000' },
  },
  {
    name: 'crm_ai_draft',
    title: 'AI Draft Message',
    description: 'Draft a follow-up message for a contact with the workspace AI; deterministic fallback when AI is unavailable.',
    readOnly: true,
    permission: 'ai.use',
    apiScope: 'ai:use',
    sampleArgs: { purpose: 'follow up after a demo', tone: 'professional' },
  },
];

function toolJson(payload: unknown): { content: [{ type: 'text'; text: string }] } {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function toolError(message: string): { content: [{ type: 'text'; text: string }]; isError: true } {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIST_LIMIT;
  return Math.max(1, Math.min(MAX_LIST_LIMIT, Math.trunc(limit)));
}

/**
 * finder4 #2: `actor` is the caller's role (a key's creator, see
 * lib/api/record-access.ts); `ctx` carries the key's scopes.
 */
function authorizeTool(ctx: AuthContext, actor: AuthContext, perm: string | null, scope: string | null): string | null {
  if (perm) {
    const denied = requirePerm(actor, perm);
    if (denied) return `Forbidden: missing permission '${perm}'.`;
  }
  if (scope) {
    const scopeDenied = requireApiKeyScope(ctx, scope);
    if (scopeDenied) return `Forbidden: API key missing scope '${scope}'.`;
  }
  return null;
}

/** Construct a request-scoped MCP server bound to one verified AuthContext. */
export function createNuCrmMcpServer(ctx: AuthContext): McpServer {
  const server = new McpServer({ name: 'nucrm-crm', version: process.env.npm_package_version || 'unknown' });
  let actorP: Promise<AuthContext> | undefined;
  const actor = () => (actorP ??= resolveRecordActor(ctx));
  /** Permission + key scope, then the owner predicate GET /api/tenant/<entity> applies (finder4 #2). */
  const listGate = async (
    entity: OwnedEntity,
    table: Parameters<typeof ownerListScope>[2],
  ): Promise<{ denied: string } | { actor: AuthContext; scope: SQL | undefined }> => {
    const a = await actor();
    const denied = authorizeTool(ctx, a, `${entity}.view`, `${entity}:read`);
    if (denied) return { denied };
    return { actor: a, scope: await ownerListScope(a, entity, table) };
  };

  server.registerTool(
    'crm_workspace_info',
    {
      title: 'Get workspace info',
      description: 'Get current NuCRM workspace metadata, authenticated role, and enabled modules.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const data = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
          const [tenant] = await tx
            .select({
              id: tenants.id,
              name: tenants.name,
              slug: tenants.slug,
              planId: tenants.planId,
              status: tenants.status,
            })
            .from(tenants)
            .where(eq(tenants.id, ctx.tenantId))
            .limit(1);

          const activeModules = await tx
            .select({ moduleId: tenantModules.moduleId })
            .from(tenantModules)
            .where(and(eq(tenantModules.tenantId, ctx.tenantId), eq(tenantModules.status, 'active')));

          return {
            workspace: tenant ?? { id: ctx.tenantId },
            actor: {
              userId: ctx.userId,
              email: ctx.user?.email ?? null,
              role: ctx.roleSlug,
              authMethod: ctx.authMethod ?? 'jwt',
            },
            activeModules: activeModules.map((m) => m.moduleId),
          };
        });
        return toolJson(data);
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to read workspace info');
      }
    },
  );

  server.registerTool(
    'crm_contacts_list',
    {
      title: 'List NuCRM contacts',
      description: 'List or search contacts in the authenticated workspace. Read-only.',
      inputSchema: {
        q: z.string().max(120).optional().describe('Search by name or email'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const gate = await listGate('contacts', contacts);
      if ('denied' in gate) return toolError(gate.denied);
      const limit = clampLimit(args.limit);
      const q = args.q?.trim();
      try {
        const rows = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
          const filters = [eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)];
          if (gate.scope) filters.push(gate.scope);
          if (q) {
            const pattern = `%${escapeLike(q)}%`;
            const searchFilter = or(
              ilike(contacts.firstName, pattern),
              ilike(contacts.lastName, pattern),
              ilike(contacts.email, pattern),
            );
            if (searchFilter) filters.push(searchFilter);
          }
          return tx
            .select({
              id: contacts.id,
              firstName: contacts.firstName,
              lastName: contacts.lastName,
              email: contacts.email,
              phone: contacts.phone,
              jobTitle: contacts.jobTitle,
              createdAt: contacts.createdAt,
            })
            .from(contacts)
            .where(and(...filters))
            .orderBy(desc(contacts.createdAt))
            .limit(limit);
        });
        return toolJson({ count: rows.length, contacts: await enforceFieldRead(gate.actor, 'contacts', rows) });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to list contacts');
      }
    },
  );

  server.registerTool(
    'crm_leads_list',
    {
      title: 'List NuCRM leads',
      description: 'List or search leads in the authenticated workspace. Read-only.',
      inputSchema: {
        q: z.string().max(120).optional().describe('Search by name, email, or company'),
        status: z.string().max(40).optional().describe('Filter by leadStatus (e.g. new, qualified)'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const gate = await listGate('leads', leads);
      if ('denied' in gate) return toolError(gate.denied);
      const limit = clampLimit(args.limit);
      const q = args.q?.trim();
      const status = args.status?.trim();
      try {
        const rows = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
          const filters = [eq(leads.tenantId, ctx.tenantId), isNull(leads.deletedAt)];
          if (gate.scope) filters.push(gate.scope);
          if (status) filters.push(eq(leads.leadStatus, status));
          if (q) {
            const pattern = `%${escapeLike(q)}%`;
            const searchFilter = or(
              ilike(leads.firstName, pattern),
              ilike(leads.lastName, pattern),
              ilike(leads.email, pattern),
              ilike(leads.companyName, pattern),
            );
            if (searchFilter) filters.push(searchFilter);
          }
          return tx
            .select({
              id: leads.id,
              firstName: leads.firstName,
              lastName: leads.lastName,
              email: leads.email,
              companyName: leads.companyName,
              leadStatus: leads.leadStatus,
              score: leads.score,
              value: leads.value,
              createdAt: leads.createdAt,
            })
            .from(leads)
            .where(and(...filters))
            .orderBy(desc(leads.createdAt))
            .limit(limit);
        });
        return toolJson({ count: rows.length, leads: await enforceFieldRead(gate.actor, 'leads', rows) });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to list leads');
      }
    },
  );

  server.registerTool(
    'crm_deals_list',
    {
      title: 'List NuCRM deals',
      description: 'List or search deals with stage and amount. Read-only.',
      inputSchema: {
        q: z.string().max(120).optional().describe('Search by deal title'),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const gate = await listGate('deals', deals);
      if ('denied' in gate) return toolError(gate.denied);
      const limit = clampLimit(args.limit);
      const q = args.q?.trim();
      try {
        const rows = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
          const filters = [eq(deals.tenantId, ctx.tenantId), isNull(deals.deletedAt)];
          if (gate.scope) filters.push(gate.scope);
          if (q) filters.push(ilike(deals.title, `%${escapeLike(q)}%`));
          return tx
            .select({
              id: deals.id,
              title: deals.title,
              amount: deals.amount,
              stage: dealStages.name,
              closeDate: deals.closeDate,
              wonAt: deals.wonAt,
              createdAt: deals.createdAt,
            })
            .from(deals)
            .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
            .where(and(...filters))
            .orderBy(desc(deals.createdAt))
            .limit(limit);
        });
        return toolJson({ count: rows.length, deals: await enforceFieldRead(gate.actor, 'deals', rows) });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to list deals');
      }
    },
  );

  server.registerTool(
    'crm_tasks_list',
    {
      title: 'List NuCRM tasks',
      description: 'List tasks in the authenticated workspace. Read-only.',
      inputSchema: {
        completed: z.boolean().optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const gate = await listGate('tasks', tasks);
      if ('denied' in gate) return toolError(gate.denied);
      const limit = clampLimit(args.limit);
      try {
        const rows = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
          const filters = [eq(tasks.tenantId, ctx.tenantId), isNull(tasks.deletedAt)];
          if (gate.scope) filters.push(gate.scope);
          if (args.completed !== undefined) filters.push(eq(tasks.completed, args.completed));
          if (args.priority) filters.push(eq(tasks.priority, args.priority));
          return tx
            .select({
              id: tasks.id,
              title: tasks.title,
              priority: tasks.priority,
              status: tasks.status,
              completed: tasks.completed,
              dueDate: tasks.dueDate,
              createdAt: tasks.createdAt,
            })
            .from(tasks)
            .where(and(...filters))
            .orderBy(desc(tasks.createdAt))
            .limit(limit);
        });
        return toolJson({ count: rows.length, tasks: await enforceFieldRead(gate.actor, 'tasks', rows) });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to list tasks');
      }
    },
  );

  server.registerTool(
    'crm_task_create',
    {
      title: 'Create NuCRM task',
      description: 'Create a follow-up task in the authenticated workspace.',
      inputSchema: {
        title: z.string().trim().min(1).max(200),
        description: z.string().max(2000).optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent']).optional().default('medium'),
        due_date: z.string().datetime().optional(),
        contact_id: uuidIdSchema.optional(),
        deal_id: uuidIdSchema.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const denied = authorizeTool(ctx, await actor(), 'tasks.create', 'tasks:write');
      if (denied) return toolError(denied);
      try {
        const [created] = await withTenantContext(ctx.tenantId, ctx.userId, async (tx) =>
          tx
            .insert(tasks)
            .values({
              tenantId: ctx.tenantId,
              title: args.title,
              description: args.description ?? null,
              priority: args.priority,
              status: 'pending',
              completed: false,
              dueDate: args.due_date ? new Date(args.due_date) : null,
              contactId: args.contact_id ?? null,
              dealId: args.deal_id ?? null,
              assignedTo: ctx.userId,
              createdBy: ctx.userId,
            })
            .returning({
              id: tasks.id,
              title: tasks.title,
              priority: tasks.priority,
              status: tasks.status,
              dueDate: tasks.dueDate,
              createdAt: tasks.createdAt,
            }),
        );
        return toolJson({ ok: true, task: created });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to create task');
      }
    },
  );

  // AI tools live in their own module to stay under the file-size ratchet.
  registerAiTools(server, ctx);

  return server;
}

/** Handle one stateless Streamable HTTP MCP request for an authenticated tenant context. */
export async function handleMcpHttpRequest(request: Request, ctx: AuthContext): Promise<Response> {
  const server = createNuCrmMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request, {
      authInfo: {
        token: ctx.authMethod ?? 'session',
        clientId: ctx.userId,
        scopes: Object.keys(ctx.permissions ?? {}).filter((k) => ctx.permissions?.[k]),
      },
    });
  } finally {
    await server.close().catch(() => undefined);
  }
}
