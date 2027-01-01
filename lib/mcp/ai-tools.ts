/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * AI tools for the built-in MCP server (#4720, child of #4691).
 *
 * The model-facing contract is the same as every other AI path in the app:
 * AI is never load-bearing. Each tool answers a deterministic fallback built
 * from the record itself when the gateway has no provider, no key, or fails,
 * and says `ai: false` so the external agent can tell the difference. Inputs
 * are validated by the tool schemas; the model never supplies SQL, table or
 * column names.
 *
 * Kept out of lib/mcp/server.ts so that file stays under the 500-line ratchet.
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { and, eq, isNull } from 'drizzle-orm';
import { contacts, deals, dealStages } from '@/drizzle/schema';
import { requirePerm, type AuthContext } from '@/lib/auth/middleware';
import { requireApiKeyScope } from '@/lib/auth/api-key';
import { withTenantContext } from '@/lib/db/rls';
import { ownedRecordAccessible, resolveRecordActor } from '@/lib/api/record-access';
import { enforceFieldRead } from '@/lib/rbac/enforce';
import { chat, GatewayError } from '@/lib/ai/gateway';
import { uuidIdSchema } from '@/lib/validation/uuid';

type ToolResult = { content: [{ type: 'text'; text: string }]; isError?: true };

const toolJson = (payload: unknown): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
});
const toolError = (message: string): ToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
});

function authorize(ctx: AuthContext, actor: AuthContext): string | null {
  const denied = requirePerm(actor, 'ai.use');
  if (denied) return "Forbidden: missing permission 'ai.use'.";
  const scopeDenied = requireApiKeyScope(ctx, 'ai:use');
  if (scopeDenied) return "Forbidden: API key missing scope 'ai:use'.";
  return null;
}

interface ContactRow {
  id: string;
  firstName: string;
  lastName: string | null;
  email: string | null;
  jobTitle: string | null;
  leadStatus: string | null;
  lifecycleStage: string | null;
}

/**
 * finder4 #2: a record the caller may not open through GET /api/tenant/<entity>/[id]
 * (no `.view`, or not owner / `view_all` / grant) reads as not found, and the row
 * goes to the model and the caller through the role's field-read rules.
 */
async function visible<T extends Record<string, unknown>>(
  actor: AuthContext,
  entity: 'contacts' | 'deals',
  id: string,
  read: () => Promise<T | undefined>,
): Promise<T | undefined> {
  if (requirePerm(actor, `${entity}.view`)) return undefined;
  if (!(await ownedRecordAccessible(actor, entity, entity === 'contacts' ? contacts : deals, id, 'read'))) return undefined;
  const row = await read();
  return row ? (await enforceFieldRead(actor, entity, [row]))[0] : undefined;
}

async function readContact(ctx: AuthContext, actor: AuthContext, id: string): Promise<ContactRow | undefined> {
  return visible(actor, 'contacts', id, () => withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
    const [row] = await tx
      .select({
        id: contacts.id,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        jobTitle: contacts.jobTitle,
        leadStatus: contacts.leadStatus,
        lifecycleStage: contacts.lifecycleStage,
      })
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.tenantId, ctx.tenantId), isNull(contacts.deletedAt)))
      .limit(1);
    return row;
  }));
}

interface DealRow {
  id: string;
  title: string;
  amount: string | null;
  stage: string | null;
  closeDate: Date | null;
  createdAt: Date;
}

async function readDeal(ctx: AuthContext, actor: AuthContext, id: string): Promise<DealRow | undefined> {
  return visible(actor, 'deals', id, () => withTenantContext(ctx.tenantId, ctx.userId, async (tx) => {
    const [row] = await tx
      .select({
        id: deals.id,
        title: deals.title,
        amount: deals.amount,
        stage: dealStages.name,
        closeDate: deals.closeDate,
        createdAt: deals.createdAt,
      })
      .from(deals)
      .leftJoin(dealStages, eq(dealStages.id, deals.stageId))
      .where(and(eq(deals.id, id), eq(deals.tenantId, ctx.tenantId), isNull(deals.deletedAt)))
      .limit(1);
    return row;
  }));
}

/** Deterministic summary of a contact, used when AI is unavailable. */
export function fallbackContactSummary(c: ContactRow): string {
  const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed contact';
  return [
    `${name}${c.jobTitle ? `, ${c.jobTitle}` : ''}.`,
    `Email: ${c.email ?? 'none on file'}.`,
    `Lead status: ${c.leadStatus ?? 'unknown'}; lifecycle stage: ${c.lifecycleStage ?? 'unknown'}.`,
  ].join(' ');
}

/** Deterministic summary of a deal, used when AI is unavailable. */
export function fallbackDealSummary(d: DealRow): string {
  return [
    // A field the role may not read is absent (enforceFieldRead), not zero.
    `Deal "${d.title}"${d.amount !== undefined ? ` worth ${Number(d.amount ?? 0)}` : ''}${d.stage ? ` at stage ${d.stage}` : ''}.`,
    `Close date: ${d.closeDate ? d.closeDate.toISOString().slice(0, 10) : 'not set'}${d.createdAt ? `; created ${d.createdAt.toISOString().slice(0, 10)}` : ''}.`,
  ].join(' ');
}

/** Deterministic draft, used when AI is unavailable. */
export function fallbackDraft(purpose: string, contact: ContactRow | undefined): string {
  const name = contact ? [contact.firstName, contact.lastName].filter(Boolean).join(' ') : 'there';
  return `Hi ${name || 'there'},\n\nI'm reaching out about ${purpose}. ` +
    `I'd be glad to share the details or answer any questions you have.\n\nWould a short call work for you this week?\n\nBest regards`;
}

export function registerAiTools(server: McpServer, ctx: AuthContext): void {
  let actorP: Promise<AuthContext> | undefined;
  const actor = () => (actorP ??= resolveRecordActor(ctx));
  server.registerTool(
    'crm_ai_summarize',
    {
      title: 'AI summarize a CRM record',
      description: 'Summarize a contact or deal with this workspace\'s AI. Falls back to a deterministic summary (ai:false) when AI is unavailable.',
      inputSchema: {
        entity_type: z.enum(['contact', 'deal']),
        entity_id: uuidIdSchema,
        instructions: z.string().max(500).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const a = await actor();
      const denied = authorize(ctx, a);
      if (denied) return toolError(denied);
      try {
        const record = args.entity_type === 'contact'
          ? await readContact(ctx, a, args.entity_id)
          : await readDeal(ctx, a, args.entity_id);
        if (!record) return toolError(`${args.entity_type} not found in this workspace.`);

        const fallback = args.entity_type === 'contact'
          ? fallbackContactSummary(record as ContactRow)
          : fallbackDealSummary(record as DealRow);

        try {
          const resp = await chat({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            action: 'summarize',
            system: 'Summarize this CRM record in 2-3 short sentences for a sales rep: who/what it is, current status, and the obvious next step. Do not invent facts.',
            messages: [{
              role: 'user',
              content: `${JSON.stringify(record)}${args.instructions ? `\nExtra instructions: ${args.instructions}` : ''}`,
            }],
            metadata: { feature: 'mcp_ai_summarize' },
          });
          const summary = resp.text.trim();
          if (summary) return toolJson({ ai: true, summary, model: resp.model });
        } catch (err) {
          if (!(err instanceof GatewayError)) throw err;
        }
        return toolJson({ ai: false, summary: fallback, note: 'AI unavailable — deterministic summary.' });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to summarize record');
      }
    },
  );

  server.registerTool(
    'crm_ai_draft',
    {
      title: 'AI draft a message',
      description: 'Draft a follow-up message for a contact with this workspace\'s AI. Falls back to a deterministic template (ai:false) when AI is unavailable.',
      inputSchema: {
        purpose: z.string().trim().min(3).max(200),
        contact_id: uuidIdSchema.optional(),
        tone: z.enum(['professional', 'friendly', 'formal', 'concise']).optional(),
        context: z.string().max(1000).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const a = await actor();
      const denied = authorize(ctx, a);
      if (denied) return toolError(denied);
      try {
        const contact = args.contact_id ? await readContact(ctx, a, args.contact_id) : undefined;
        if (args.contact_id && !contact) return toolError('contact not found in this workspace.');

        try {
          const resp = await chat({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            action: 'draft',
            system: `You are a sales assistant. Write a short (under 120 words) ${args.tone ?? 'professional'} follow-up message. Output only the message body.`,
            messages: [{
              role: 'user',
              content: [
                `Purpose: ${args.purpose}`,
                contact ? `Contact: ${JSON.stringify(contact)}` : null,
                args.context ? `Context: ${args.context}` : null,
              ].filter(Boolean).join('\n'),
            }],
            metadata: { feature: 'mcp_ai_draft' },
          });
          const draft = resp.text.trim();
          if (draft) return toolJson({ ai: true, draft, model: resp.model });
        } catch (err) {
          if (!(err instanceof GatewayError)) throw err;
        }
        return toolJson({ ai: false, draft: fallbackDraft(args.purpose, contact), note: 'AI unavailable — deterministic draft.' });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : 'Failed to draft message');
      }
    },
  );
}
