# Changelog

All notable changes to NuCRM are documented here.

---

## [Unreleased]

### Destructive confirmations (#4113)

- Lead deletion, project-related unlinking, and lead-warming campaign archiving now go through
  `confirmThen(...)` instead of deleting on a single icon click


### Portal navigation (#4121)

- Added a small-screen navigation toggle that opens a drawer with the same Home/Tickets/Invoices/
  Quotes/Help links, a backdrop, Escape handling, focus into the drawer and focus restore on close
- The drawer closes automatically on route change


### Audit exports (#4135)

- Tenant CSV export now requests the documented 100-row cap and states that limit in the UI and
  post-export toast, instead of asking for 10,000 rows and silently receiving 100
- Superadmin export now fetches in 500-row pages up to 10,000 and reports truncation, instead of
  building one large in-memory payload


### Notification digest (#4088)

- New daily `notification-digest` cron (manifest-driven) groups unread notifications per member
  and sends one email per member with a link to `/tenant/notifications`
- Email channel preferences are honoured via the shared `channelEnabled()` resolver; members with
  the channel off, and members with nothing unread, receive nothing
- Provider refusals are counted and surfaced with HTTP 502 instead of being reported as sent
### Bundle size (#4069, partial)

- All 10 chart pages now import recharts through `components/charts/lazy-recharts.tsx`, which
  `next/dynamic`-loads each chart primitive with `ssr: false` instead of shipping recharts in the
  initial client bundle
- Added a screen asserting the wrapper is the only runtime recharts importer
- The 4,355-line `components/tenant/docs-client.tsx` split remains a separate piece of work
### Portal KB feedback (#4128)

- Added an authenticated, rate-limited `POST /api/public/kb/articles/[id]` feedback endpoint that
  increments `helpful` / `notHelpful` only for published, live articles in the portal identity's tenant
- The portal article page now posts the vote, disables further voting, and shows an accessible error
  instead of only changing local styling
### AI typeahead (#4134)

- The four AI entity-search pages now disable their search query until the debounced input has
  non-whitespace text, so mounting a page no longer fires an empty API request

### Feature flags (#4090)

- Removed three flags (`new-pipeline-ui`, `bulk-email-campaigns`, `advanced-forecasting`) that had
  no enforcement point and falsely advertised a controlled rollout
- `realtime-notifications` now gates `GET /api/tenant/notifications/stream`, and
  `ai-lead-scoring` gates all admin lead-scoring routes via `requireFeatureFlag()` (403 when off)
- Added a screen tying every declared flag to a named enforcement point

### External document access — SDK, REST, MCP

- **SDK**: `documents.get()`/`create()` now unwrap the `{ data }` envelope; `list()` has accurate
  `StoredDocument`/`DocumentPage` types and supports `entityType`, `entityId` and `folderId`
  filters (`lib/sdk/resources/documents.ts`)
- **SDK**: `FileSDK.download()`/`getPresignedUrl()` now call the real `GET /files?id=...` route
  instead of non-existent `/files/{id}/download` and `/presigned` endpoints
- **SDK**: `FileSDK.uploadPresigned()` now uses `POST /documents` (the real presigned-upload flow)
  instead of the non-existent `/files/upload/presigned` endpoint; it takes `sizeBytes`
- **REST**: `GET /api/tenant/documents` and `GET /api/tenant/documents/{id}` are documented in
  `public/api/openapi.yaml` with an `ApiKeyAuth` security scheme and the correct `/api/tenant` base URL
- **MCP**: new read-only, stateless Streamable HTTP server exposing `crm_documents_list`,
  `crm_document_get` and `crm_document_read_text` (`examples/mcp-documents/`)
- **Docs**: new [AI service quickstart](public/developer/ai-service-quickstart.md); stale `/api/v2`
  and `@nucrm/sdk` references corrected in the developer guides
- **Dependency**: `@modelcontextprotocol/sdk@1.32.2` added

### Pre-Prod Bring-Up Fixes (2026-09-15)

Fixes for the UpCloud pre-prod stack, plus the issue register that tracks the work
(see [`docs/infra/PREPROD-ISSUE-REGISTER.md`](infra/PREPROD-ISSUE-REGISTER.md)).

- **First-run setup**: the setup form now sends the key in the `x-setup-key` header — the
  route only reads the header in production, so super-admin creation always returned 403
  (`app/setup/SetupClient.tsx`, PP-003)
- **Backups**: `backup.sh` deletes the partial dump when `pg_dump` fails, instead of leaving
  a truncated file that passes the sanity check (PP-004)
- **Healthchecks**: `nginx` and `app` probe `127.0.0.1` — inside a container `localhost`
  resolves to `::1` while nginx binds IPv4 only, so healthy services read as unhealthy
  (PP-001, PP-002)
- **Image/build**: `NEXT_PUBLIC_APP_URL` and `NODE_OPTIONS` are now build args, and
  `realtime.ts` is copied into the runner image (PP-005 … PP-007)
- **Compose**: declared the `alertmanagerdata` volume (an undeclared volume aborted the whole
  project) and pinned MinIO to `quay.io` releases plus `pgbouncer:v1.23.1-p3` (PP-008, PP-009)
- **Docs**: new pre-prod issue register (22 tracked issues), fix log + lessons learned, and a
  GitHub push-access note under `docs/infra/`
- **GitHub filing**: the 13 open findings are pre-written as issue payloads in
  [`docs/infra/issues/`](infra/issues/README.md) (in `bug_report.yml` shape) and filed with
  `scripts/create-preprod-issues.sh` — idempotent, `--dry-run` needs no token
- **Still open**: RLS policies reject the pre-auth bootstrap paths (signup, first super-admin,
  login-attempt logging → brute-force lockout silently disabled), `pg_dump` needs a `BYPASSRLS`
  role, and the tenant-isolation gate reports 21 table gaps (PP-010 … PP-015)

### Plugin System (New)

A complete custom plugin system that lets users connect to ANY external API.

- **Schema**: `custom_plugins` + `plugin_execution_logs` tables in `drizzle/schema/plugins.ts`
- **Engine**: HTTP execution engine (`lib/plugins/engine.ts`) with 6 auth types:
  - `bearer` - Authorization: Bearer token
  - `basic` - Authorization: Basic base64(user:pass)
  - `api_key_header` - Custom header name with API key value
  - `api_key_query` - API key appended as query parameter
  - `oauth2_client_credentials` - Fetches token from tokenUrl first, then uses it
  - `none` - No authentication
- **Variable Interpolation**: `{{variable}}` syntax in URL paths and request body templates
- **Webhook Receiver**: Inbound webhook endpoint with HMAC-SHA256 signature verification
- **Encryption**: Credentials encrypted at rest using AES-256-GCM (`lib/plugins/crypto.ts`)
- **Rate Limiting**: Sliding-window rate limiter (60 req/min per plugin) on webhook routes
- **API**: Full CRUD at `/api/tenant/plugins/` with endpoints for:
  - `GET /api/tenant/plugins/` - List all tenant plugins
  - `POST /api/tenant/plugins/` - Create new plugin
  - `GET /api/tenant/plugins/[id]/` - Get plugin detail
  - `PATCH /api/tenant/plugins/[id]/` - Update plugin
  - `DELETE /api/tenant/plugins/[id]/` - Soft delete plugin
  - `POST /api/tenant/plugins/[id]/test/` - Test connection
  - `POST /api/tenant/plugins/[id]/execute/` - Execute an action
  - `GET /api/tenant/plugins/[id]/logs/` - Paginated execution logs
  - `POST /api/tenant/plugins/webhook/[id]/` - Inbound webhook receiver
- **UI**: Full management page at `/tenant/plugins` with:
  - Create wizard (basic info, auth config, actions, review)
  - Plugin templates (Generic REST, Stripe-style, GitHub API)
  - Execution log viewer
  - Enable/disable toggles and test buttons

### Architecture Separation

Three distinct systems are now properly separated:

| System       | Purpose                             | Location            |
| ------------ | ----------------------------------- | ------------------- |
| Modules      | Internal feature packs (plan-gated) | `lib/modules/`      |
| Integrations | First-party curated providers       | `lib/integrations/` |
| Plugins      | User-created custom connectors      | `lib/plugins/`      |

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full details.

### Docker Compose Separation

- `docker-compose.yml` (root) - Lean dev environment with just Redis. App runs via `npm run dev` on host.
- `deploy/docker-compose.production.yml` - Full production stack with nginx, app (x2 replicas), worker, cron, Redis, MinIO, and monitoring. PostgreSQL runs on the host.

### Contributor Fixes (PR #39)

Fixes from opencode contributor addressing multiple build and runtime issues:

- Fixed broken `db.insert().values({} as any)` pattern across 5 route files
- Fixed column name mismatches (`type` -> `eventType`, `event` -> `eventType`, `stageOrder` -> `order`)
- Fixed pipeline/stage creation in industry-templates
- Added missing Products page (`/tenant/products`)
- Added missing Import/Export page (`/tenant/settings/import-export`)
- CSRF exemption for `/api/setup/` and `/api/tenant/onboarding/`
- DB migration: `role` -> `role_slug` rename in invitations table
- Cron scheduler env access fix for TypeScript strict mode

### Font Color Fix

Changed text colors for better readability:

- **Light mode**: Foreground color changed from dull dark (`hsl(222, 24%, 10%)`) to pure black (`hsl(0, 0%, 0%)`)
- **Dark mode**: Foreground color changed from muted light (`hsl(210, 20%, 92%)`) to pure white (`hsl(0, 0%, 100%)`)
- Updated `--foreground`, `--card-foreground`, `--popover-foreground`, and `--secondary-foreground` in both modes

### v1 API Removal

All `/api/v1/*` routes deleted. Migration guide retained at `docs/API_MIGRATION_v1_to_v2.md` for reference.

### Sidebar Navigation Changes

Integrations removed from main sidebar navigation. The page remains accessible at `/tenant/integrations` for direct access. Plugins (`/tenant/plugins`) is now the primary user-facing extensibility surface in the Developer section.

### Webhook Enhancements

`fireWebhooks()` call added to all major CRUD routes (contacts, deals, leads, tasks, tickets, invoices, companies, documents, quotes, orders, contracts, subscriptions) enabling real-time event notifications for plugins and external systems.
