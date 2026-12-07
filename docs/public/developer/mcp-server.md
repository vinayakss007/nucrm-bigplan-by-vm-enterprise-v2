# Built-in MCP Server (`/api/v1/mcp`)

NuCRM ships a built-in stateless [Model Context Protocol (MCP)](https://modelcontextprotocol.io)
server at `/api/v1/mcp` so AI assistants and IDE agents (Claude Desktop, Cursor, Antigravity,
custom agents) can query workspace CRM records and create follow-up tasks directly using a
tenant-scoped API key.

> **Workspace setup:** Enable the **`mcp-server`** module in **Settings → Modules** or visit
> **Developer → MCP Server** (`/tenant/mcp`) for one-click activation, a copy-ready `mcp.json`
> snippet, and an interactive JSON-RPC playground.

---

## Endpoint & transport

- **URL:** `https://<your-domain>/api/v1/mcp`
- **Transport:** Stateless Streamable HTTP JSON-RPC (`@modelcontextprotocol/sdk`)
- **Supported methods:**
  - `POST /api/v1/mcp` — Execute MCP JSON-RPC requests (`initialize`, `tools/list`, `tools/call`,
    etc.). Clients **must** send `Accept: application/json, text/event-stream` and
    `Content-Type: application/json`.
  - `GET /api/v1/mcp` — Returns authenticated discovery metadata (`endpoint`, `transport`,
    `module`, `tools`). Requests with `Accept: text/event-stream` return `405 Method Not Allowed`
    because this stateless endpoint does not maintain long-lived SSE streams.
  - `DELETE /api/v1/mcp` — Returns `405 Method Not Allowed` (there is no persistent server-side
    MCP session to terminate).

---

## Enabling the module

The `mcp-server` module is registered in `lib/modules/registry.ts` and available on `free`,
`starter`, `pro`, and `enterprise` plans.

1. Open **Developer → MCP Server** (`/tenant/mcp`) or **Settings → Modules**.
2. Toggle **MCP Server** (`mcp-server`) on for your workspace.
3. Generate a dedicated API key under **Settings → API keys** with only the scopes your agent needs.

If the module is disabled for a workspace, `/api/v1/mcp` denies requests via
`requireModule(..., 'mcp-server')`.

---

## Authentication

| Client type                            | Header / auth mechanism                | Notes                                                             |
| -------------------------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| **External MCP clients**               | `Authorization: Bearer ak_live_...`    | Uses a tenant-scoped API key (`/api/v1/` routes accept API keys). |
| **Browser playground (`/tenant/mcp`)** | Active session cookie + `X-CSRF-Token` | Used automatically by the built-in UI playground.                 |

---

## Client configuration (`mcp.json`)

Add the NuCRM endpoint to your MCP client configuration (replace `<your-domain>` and
`ak_live_...` with your workspace domain and API key):

```json
{
  "mcpServers": {
    "nucrm": {
      "url": "https://<your-domain>/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer ak_live_..."
      }
    }
  }
}
```

---

## Available tools

All built-in tools are implemented in `lib/mcp/server.ts`.

| Tool                 | Description                                                  | Inputs                                                                                                                            | RBAC permission | API key scope    |
| -------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------- |
| `crm_workspace_info` | Return current tenant ID, user ID, and role (`readOnlyHint`) | None                                                                                                                              | —               | Valid tenant key |
| `crm_contacts_list`  | Search/list tenant contacts (`readOnlyHint`)                 | `q?`, `limit?` (`1`–`50`, default `20`)                                                                                           | `contacts.view` | `contacts:read`  |
| `crm_leads_list`     | Search/list tenant leads (`readOnlyHint`)                    | `q?`, `status?`, `limit?` (`1`–`50`, default `20`)                                                                                | `leads.view`    | `leads:read`     |
| `crm_deals_list`     | Search/list tenant deals (`readOnlyHint`)                    | `q?`, `limit?` (`1`–`50`, default `20`)                                                                                           | `deals.view`    | `deals:read`     |
| `crm_tasks_list`     | Filter/list tenant tasks (`readOnlyHint`)                    | `completed?`, `priority?`, `limit?` (`1`–`50`, default `20`)                                                                      | `tasks.view`    | `tasks:read`     |
| `crm_task_create`    | Create a follow-up task tagged `source: 'mcp'`               | `title` (required), `description?`, `priority?` (`low` \| `medium` \| `high` \| `urgent`), `due_date?`, `contact_id?`, `deal_id?` | `tasks.create`  | `tasks:write`    |

> **Tip:** Grant the narrowest possible API key scopes. For read-only agents, assign only the
> `:read` scopes above and omit `tasks:write`.

---

## Quick verification with `curl`

### 1. Initialize

```bash
curl -sS -X POST "https://<your-domain>/api/v1/mcp" \
  -H "Authorization: Bearer $NUCRM_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "curl-check", "version": "1.0.0" }
    }
  }'
```

### 2. List tools

```bash
curl -sS -X POST "https://<your-domain>/api/v1/mcp" \
  -H "Authorization: Bearer $NUCRM_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/list",
    "params": {}
  }'
```

### 3. Call a tool

```bash
curl -sS -X POST "https://<your-domain>/api/v1/mcp" \
  -H "Authorization: Bearer $NUCRM_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "crm_contacts_list",
      "arguments": { "limit": 5 }
    }
  }'
```

---

## Tenant isolation & security model

Every request to `/api/v1/mcp` passes through the full NuCRM API security pipeline:

1. **Route & module gate** (`app/api/v1/mcp/route.ts`): `withApiRoute` -> `limiters.api` ->
   `requireAuth` -> `requireModule(..., 'mcp-server')`.
2. **RBAC + API key scope enforcement** (`lib/mcp/server.ts`): every tool checks both
   `requirePerm(...)` and `requireApiKeyScope(...)` before touching data.
3. **Database RLS context**: all queries run inside `withTenantContext(ctx, ...)` so PostgreSQL
   Row-Level Security confines every read and write strictly to the authenticated tenant. An API
   key issued for Tenant A cannot read or write Tenant B's records.

---

## Built-in server vs. `examples/mcp-documents`

| Option                                                                                           | Endpoint / runtime                               | Tools                                                              | Best for                                              |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------- |
| **Built-in MCP Server** (this doc)                                                               | Hosted at `/api/v1/mcp`                          | Contacts, leads, deals, tasks list + task creation, workspace info | Immediate agent integration with zero extra processes |
| **Document MCP example** ([`examples/mcp-documents`](../../../examples/mcp-documents/README.md)) | Standalone Node/TS process calling `/api/tenant` | `crm_documents_list`, `crm_document_get`, `crm_document_read_text` | Read-only document retrieval & signed URLs            |

---

## Related

- [Authentication](./authentication.md) — API key generation and tenant scoping
- [Workspace Admin → Integrations](../admin-guide/integrations.md) — configuring modules and API keys
- [REST API Reference](./rest-api.md) — standard HTTP endpoints
