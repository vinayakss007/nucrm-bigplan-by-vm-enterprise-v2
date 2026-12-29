# MCP Integration Report — NuCRM Enterprise (`v0.9.3+`)

This report outlines how to add full **Model Context Protocol (MCP)** support to NuCRM Enterprise, grounded in the codebase's existing SDK, auth, RLS, AI gateway, and CI guardrails.

---

## 1. What Already Exists in the Repository

NuCRM already has the foundational building blocks for MCP:

| Component | Current Location | What It Provides |
| --- | --- | --- |
| **MCP SDK** | [package.json](../../package.json) | `@modelcontextprotocol/sdk` (`1.32.2`) is already installed. |
| **Reference MCP Server** | [examples/mcp-documents/server.ts](../../examples/mcp-documents/server.ts) | Stateless Streamable HTTP (`WebStandardStreamableHTTPServerTransport` + `McpServer`) exposing 3 read-only document tools (`crm_documents_list`, `crm_document_get`, `crm_document_read_text`). Tested by [mcp-documents-service.test.ts](../../tests/unit/mcp-documents-service.test.ts). |
| **Tenant API Key Auth** | [lib/auth/api-key.ts](../../lib/auth/api-key.ts) | `tryApiKeyAuth()` validates `Authorization: Bearer ak_...` (SHA-256 hashed), checks expiry & active tenant membership, and binds `setTenantContext()`. |
| **Edge Proxy Allowlist** | [proxy.ts](../../proxy.ts) | `API_KEY_ALLOWED_PREFIXES = ['/api/v1/', '/api/v2/', '/api/tenant/']` governs where `ak_` bearer keys are accepted at the edge. |
| **Multi-Provider AI Gateway** | [lib/ai/gateway.ts](../../lib/ai/gateway.ts) | Unified provider routing (OpenAI, Anthropic, Groq, Ollama), credit deduction, and `ai_activity` audit logging. |
| **SSRF Guard** | `@/lib/security/ssrf` (`safeFetch`) | Existing SSRF-safe HTTP client for outbound integrations. |

### Current Gaps
- `examples/mcp-documents/server.ts` runs as a standalone Node/TSX process (`PORT=3100`) and only covers 3 document-read tools.
- There is no **in-app Next.js MCP endpoint** covering core CRM entities (Leads, Contacts, Deals, Tasks, Tickets, Notes) or Super Admin operations.
- There is no **MCP Client** inside NuCRM's AI Assistant (`app/api/tenant/ai/*`) to call external MCP servers (Slack, GitHub, Notion, internal tools).

---

## 2. Recommended Architecture (Two Tracks)

### Track A — NuCRM as a Built-in MCP Server (Inbound)
Expose NuCRM tools directly from Next.js so external AI clients (**Claude Desktop, Cursor, Antigravity, ChatGPT, custom agents**) can connect with a single URL and tenant API key—no separate sidecar process required.

#### 1. Route & Edge Proxy Placement
- **Recommended endpoint:** `POST` / `GET` / `DELETE` at **`app/api/v1/mcp/route.ts`** (`/api/v1/mcp`).
- **Why `/api/v1/mcp`:** [proxy.ts](../../proxy.ts) already includes `'/api/v1/'` in `API_KEY_ALLOWED_PREFIXES`. Mounting under `/api/v1/mcp` avoids edge-proxy rejections for `Bearer ak_...` requests. (If you prefer `/api/mcp`, add `'/api/mcp'` to `API_KEY_ALLOWED_PREFIXES` in `proxy.ts`.)
- **CSRF handling:** `Bearer ak_...` API requests bypass double-submit cookie CSRF checks in `lib/auth/middleware.ts`, whereas browser cookie sessions must still pass CSRF. Require `Authorization: Bearer ak_...` (or explicit JWT bearer) on `/api/v1/mcp`.

#### 2. Transport Mode: Stateless Streamable HTTP
Use `WebStandardStreamableHTTPServerTransport` (already proven in `examples/mcp-documents/server.ts`) with `sessionIdGenerator: undefined`:
- Works cleanly inside serverless/multi-worker Next.js without sticky sessions or in-memory session leaks.
- Per request:
  1. Authenticate via `requireAuth(request)` (supports `tryApiKeyAuth()` + `checkApiKeyCallQuota()`).
  2. Enforce per-key/per-IP rate limit (`limiters.api`).
  3. Build a request-scoped `McpServer` registering only tools permitted by `ctx.permissions` (or validate `requirePerm(ctx, ...)` inside each tool handler).
  4. Handle the `Request` with `transport.handleRequest(request)`.

#### 3. Tenant Isolation, RBAC, and Repository Guardrails
To pass NuCRM's CI guards and security invariants:
- **Never accept `tenantId` from MCP tool arguments** — always use `ctx.tenantId` from the authenticated API key.
- **Database access:** Never import raw `db` from `@/drizzle/db` directly in new modules (enforced by `guard:tenant-db-context` and `guard:portal-rls-context`). Always execute DB work through `withTenantContext(ctx.tenantId, ctx.userId, async (tx) => ...)` (or `withSecurityContext` for Super Admin tools).
- **RBAC + Module gating:** Check `requirePerm(ctx, '<entity>.<action>')` and `requireModule(ctx, '<module>')` before running any query/mutation.
- **API envelope & error logging:** Wrap route handlers with `withApiRoute(...)`, return HTTP errors via `apiFail(...)` (`@/lib/api/api-envelope`), and report unexpected failures via `logError(...)`.
- **File size ceiling:** Keep every new `.ts` file `<= 500` lines (`scripts/check-file-size.mjs`) by splitting tool groups into `lib/mcp/tools/crm.ts`, `lib/mcp/tools/documents.ts`, `lib/mcp/tools/superadmin.ts`, and `lib/mcp/server.ts`.

#### 4. Tool & Resource Roadmap

| Phase | Scope | Tools / Resources | Annotations & Guards |
| --- | --- | --- | --- |
| **Phase 1: Read-Only CRM** | Safe agent context retrieval | `crm_contacts_search`, `crm_contact_get`, `crm_leads_list`, `crm_deals_list`, `crm_deal_pipeline_summary`, `crm_tasks_list`, `crm_tickets_list`, `crm_documents_list`, `crm_document_read_text`, plus MCP Resources (`nucrm://contacts/{id}`, `nucrm://deals/{id}`) | `readOnlyHint: true`, `destructiveHint: false`; `*.view` permissions; bounded `limit <= 50`; PII/secret scrubbing |
| **Phase 2: Controlled Writes** | Operational CRM actions | `crm_contact_create`, `crm_lead_create`, `crm_task_create`, `crm_note_add`, `crm_deal_stage_update` | `readOnlyHint: false`; `*.create` / `*.edit` permissions; Zod schema validation; `audit_logs` entry tagged `source: 'mcp'` |
| **Phase 3: Super Admin Ops** | Platform triage (strictly gated) | `superadmin_errors_list`, `superadmin_error_report_github`, `superadmin_health_summary` | Hard check `ctx.isSuperAdmin === true` (and never enabled on standard tenant keys) |

---

### Track B — NuCRM as an MCP Client (Outbound, AI Assistant Tool Use)
Allow NuCRM's own AI Assistant (`app/api/tenant/ai/*`) and workflows to call external remote MCP servers configured by a tenant (e.g., GitHub, Slack, Notion, Linear, internal ERP).

1. **Tenant MCP Registry (`lib/mcp/client.ts` + DB table or `platform_settings`)**:
   - Store `{ id, tenantId, name, url, authType, encryptedCredentials, allowedTools, enabled }` per tenant.
   - Encrypt credentials using the existing secret encryption pattern in `lib/ai/secrets.ts`.
   - Manage connections in a new tab under `/tenant/settings/integrations` or `/tenant/plugins`.
2. **Strict SSRF & Execution Safety**:
   - **Remote HTTP/SSE only** for multi-tenant SaaS: never allow arbitrary `stdio` command execution from tenant UI.
   - Route every outbound MCP connection and JSON-RPC call through `safeFetch` (`@/lib/security/ssrf`) so tenants cannot probe `127.0.0.1`, `169.254.169.254`, Postgres (`5432`), or Redis (`6379`).
3. **AI Gateway Tool-Calling Loop (`lib/ai/gateway.ts`)**:
   - Add optional `tools` and `maxToolSteps` (e.g., capped at `5`, `10s` per-tool timeout) to `GatewayRequest`.
   - Enforce `checkTokenAndLimits()` and `deductCredits()` across the multi-turn tool loop, and record tool invocations in `ai_activity`.

---

## 3. Client Connection Example (Once `/api/v1/mcp` Is Added)

External clients (Antigravity, Claude Desktop, Cursor) can connect via `mcp.json`:

```json
{
  "mcpServers": {
    "nucrm": {
      "url": "https://your-domain.com/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer ak_live_your_scoped_key"
      }
    }
  }
}
```

Recommended key scopes for an agent:
- Read-only assistant: `contacts.view`, `leads.view`, `deals.view`, `tasks.view`, `documents.view`
- Sales copilot: add `tasks.create`, `notes.create`, `leads.create` (avoid `*` or `all`).

---

## 4. Suggested Implementation Order

1. **Step 1 (1–2 days):** Create `lib/mcp/server.ts` + `app/api/v1/mcp/route.ts` with Phase 1 read-only tools (`contacts`, `leads`, `deals`, `tasks`, `documents`), unit tests (`vitest`), and run all CI guards (`guard:tenant-db-context`, `guard:api-envelope`, `guard:portal-rls-context`, `check-file-size`).
2. **Step 2 (1–2 days):** Add Phase 2 write tools (`crm_task_create`, `crm_note_add`, `crm_lead_create`) with `audit_logs` attribution and per-scope API key UI presets under `/tenant/settings/api-keys`.
3. **Step 3 (2–3 days):** Add Track B (`lib/mcp/client.ts` + `safeFetch` remote MCP connector + tool-calling loop in `lib/ai/gateway.ts`) for NuCRM's AI Assistant.
