# Plugin authoring

How a tenant connects an external tool to NuCRM, and how the code executes it.
The implementation is `lib/plugins/`; the admin UI is `/tenant/plugins`.

> A plugin is one HTTP integration owned by one tenant: a base URL, an auth
> configuration, and a list of actions. It is not a marketplace app and it
> does not run code from the vendor.

## 1. The record

`PluginDefinition` (`lib/plugins/types.ts`):

| Field | Meaning |
| --- | --- |
| `baseUrl` | Origin every action path is resolved against. Must parse as a URL. |
| `authType` / `authConfig` | How requests are authenticated (below). `authConfig` is stored encrypted. |
| `customHeaders` | Extra static headers sent with every action. |
| `actions` | `PluginAction[]`: `id`, `name`, `method`, `path`, `bodyTemplate?`, `responseMapping?`. |
| `webhookSecret` | When set, inbound calls to this plugin's webhook URL must be signed. |
| `status` | `active` / `disabled` / `error`. |
| `lastUsedAt`, `lastError` | Written by the engine after every execution; `lastError` is shown on the plugin card. |

Routes: `GET/POST /api/tenant/plugins`, `GET/PATCH/DELETE /api/tenant/plugins/[id]`.
Registration is admin-only and the tenant always comes from the session.

## 2. Authentication

| `authType` | Config it stores | Sent as |
| --- | --- | --- |
| `none` | — | nothing |
| `bearer` | `token` | `Authorization: Bearer <token>` |
| `basic` | `username`, `password` | `Authorization: Basic …` |
| `api_key_header` | `headerName`, `apiKey` | that header |
| `api_key_query` | `paramName`, `apiKey` | that query parameter |
| `oauth2_client_credentials` | `clientId`, `clientSecret`, `tokenUrl`, `scope?` | a fresh token per execution |
| `oauth2_authorization_code` | `clientId`, `clientSecret`, `authorizeUrl`, `tokenUrl`, `scope?` + stored tokens | `Authorization: Bearer <accessToken>` |

### OAuth2 authorization code

The three-legged flow is the one a normal SaaS consent screen speaks:

1. Save the plugin with the provider's client id/secret, authorize URL and token
   URL. Both URLs must be https; the save routes reject an incomplete config.
2. Press **Connect OAuth** on the plugin card. `GET
   /api/tenant/plugin-engine/oauth/authorize?pluginId=…` redirects to the
   provider with a ten-minute HMAC-signed `state` that names the plugin, tenant
   and user, and a fixed callback URI derived from `NEXT_PUBLIC_APP_URL`.
3. `GET /api/tenant/plugin-engine/oauth/callback` re-verifies the state against
   the logged-in user and tenant, exchanges the code, and stores the tokens in
   the same encrypted `authConfig`. It redirects to `/tenant/plugins` with
   `oauth=connected` or `oauth=error&reason=…`.

The engine refreshes an expired token before an action, persists the rotated
values, and on a `401` from the provider it refreshes and retries the request
exactly once. API reads never return a token: `redactAuthConfig` exposes only a
masked secret and `connected: true|false`.

## 3. Actions and templates

`path`, `bodyTemplate` and the params object share one interpolation: `{{name}}`
is replaced with `params.name` (an unknown name becomes the empty string). The
body template is parsed as JSON when it can be, otherwise sent as text.
`responseMapping` maps output keys to dot-paths of the response, e.g.
`{ "id": "data.id" }`.

The action tester (`components/tenant/plugins/action-tester.tsx`) discovers the
variables in an action with `extractTemplateVariables` and asks for their
values before running it; the response body is shown inline.

`lib/plugins/templates.ts` is the starter catalogue the create form offers
(HubSpot, Slack, Airtable, Notion, Google Sheets, Resend, Zendesk, Stripe,
GitHub and a generic REST entry). A template is metadata only: the user still
supplies their own credentials.

## 4. Execution

`executePluginAction` (`lib/plugins/engine.ts`):

1. refresh an expired OAuth token (see above);
2. interpolate the path, resolve it against `baseUrl`;
3. build auth headers from `authConfig`, then add `customHeaders`;
4. build the body from `bodyTemplate`;
5. send through `safeFetch` (`lib/security/ssrf.ts`) with a 10 s timeout;
6. write a `plugin_execution_logs` row (authorization header redacted) and set
   `lastUsedAt` / `lastError` on the plugin, inside the tenant's RLS context.

`testPluginConnection` hits the base URL with the same auth to prove the
endpoint answers. `POST /api/tenant/plugins/[id]/test` exposes it;
`POST /api/tenant/plugins/[id]/execute` runs an action and
`GET /api/tenant/plugins/[id]/logs` reads the execution history.

## 5. Inbound webhooks (the vendor calls us)

`POST /api/tenant/plugins/webhook/[id]` is the per-plugin receiver. When the
plugin has a `webhookSecret`, the caller must send an HMAC-SHA256 of the raw
body (hex, optional `sha256=` prefix) in the signature header. Comparison is
constant-time. An optional timestamp header is checked against a five-minute
window with one minute of future skew; without either, the payload is accepted
only when the operator set `ALLOW_INSECURE_WEBHOOKS=true` (fail-closed by
default, `lib/webhooks/verification-skip.ts`). Every accepted call is logged to
`plugin_execution_logs`.

There is no replay cache: a signed payload stays valid inside the timestamp
window, so handlers must be idempotent on their own payload id.

## 6. Outbound webhooks (we call the vendor)

Separate from plugins: `/api/tenant/webhooks` registers a URL, an event list and
a signing secret. `lib/webhooks/delivery.ts` queues each event
(`event-catalog.ts` is the event list), signs the request with HMAC-SHA256
(`sha256=<digest>`), retries, and moves exhausted deliveries to the dead-letter
queue (`lib/webhooks/dlq.ts`) shown at `/tenant/settings/webhooks/dlq`.
Receivers should verify the signature against the raw body and treat a repeated
delivery id as the same event (`lib/webhooks/idempotency.ts`).

## 7. Security rules a plugin author must not break

- `baseUrl`, `tokenUrl` and action paths are tenant-supplied: any new fetch must
  go through `safeFetch`, never a raw `fetch`.
- Credentials live in `authConfig` only, encrypted with AES-256-GCM
  (`lib/plugins/crypto.ts`) under `ENCRYPTION_KEY`; they must never be logged,
  echoed in an error, or returned by an API. Reads are masked.
- A statement that touches tenant tables must run on a handle from
  `withTenantContext` / `withTenantDb` with the tenant named from the verified
  session or plugin row, never from the request body.
- Mark every credential field `secret: true` in its `FieldDef`; a guard walks
  all rendered fields and fails CI when the flag and the key-name mask disagree.

## 8. Adding a built-in provider

1. Add `lib/integrations/providers/<name>.ts` with a `ProviderDefinition`.
2. Register it in `builtInProviders` (`lib/integrations/registry.ts`) and add
   its handler to `getHandler`.
3. If the vendor pushes data, map it in `lib/webhooks/inbound-stages.ts` (or add
   a plugin template when it is a generic REST API instead).
