# 01 — Architecture

The process model, the request pipeline, and where each responsibility lives.
Read this before the data model or RBAC docs — they assume these layers.

## Stack

- **Next.js (app-router)** — one codebase serves the pages under `app/` and the
  JSON API under `app/api/**/route.ts`. The API is what a rebuild must reproduce
  faithfully; the UI is a consumer of it.
- **Drizzle ORM** over **PostgreSQL**. Schema is TypeScript
  (`drizzle/schema/*.ts`) but **row-level security is not** — it lives only in
  raw SQL migrations (`drizzle/migrations/*.sql`). Do not expect `drizzle-kit`
  to generate the policy DDL; it never did (see 02 § Migrations).
- **Multi-tenant, single-database**, isolated by FORCE RLS keyed on a
  `tenant_id` column + a per-request GUC. There is no schema-per-tenant and no
  row-hack in application code — the database is the isolation boundary.

## Layering

```
edge           request-scoped              handler (per route)
────           ───────────────             ────────────────────
proxy.ts  ──▶  requireAuth()  ──▶  withApiRoute(handler)
(JWT verify,     (session →           (pins ONE pool client
 rate buckets)   AuthContext,          for the whole handler so
                 CSRF backstop)        setTenantContext GUCs apply
                                       to every query + tx)
                                          │
                                          ▼
                                       db (Proxy) → Pool → Postgres
                                       (FORCE RLS via app.current_* GUCs)
```

### Edge gate — `proxy.ts` (Next 16; formerly `middleware.ts`)

Runs before the handler. Verifies the session JWT at the edge and applies
coarse rate buckets (`RATE_LIMIT_UNAUTH=30`, `AUTH=120`, `READS=300`,
`API_KEY=300`). It is a _first line_; it does not build the `AuthContext` and
is not the authorization authority. Every real permission check happens in the
handler via `requireAuth` + `can()` + `enforceField*`. A rebuild can keep this
thin — correctness does not depend on it, cost (rejecting unauthed junk early)
does.

### Request auth — `requireAuth()` in `lib/auth/middleware.ts:116` (re-pinned 2026-12-30 from `:202`, the cached-session re-check moved to lib/auth/session-authz.ts; earlier that day from `:201`)

The single gate a handler calls to learn _who_ is making the request:

- Reads the `nucrm_session` cookie, verifies the JWT, loads the user, and loads
  the role's permissions: `COALESCE(roles.permissions,'{}'::jsonb)`
  (`lib/auth/middleware.ts:262`, re-pinned 2026-12-30 from `:338`, earlier that day from `:333`).
- Returns an **`AuthContext`** (`lib/auth/middleware.ts:400-419`):
  `{ tenantId, userId, roleSlug, permissions: Record<string,boolean>, isAdmin }`.
  This object is threaded into every downstream check (`can(ctx, …)`,
  `enforceFieldRead(ctx, …)`).
- **CSRF is enforced at the edge**: `proxy.ts` validates the double-submit pair for
  every `/api/` mutation; `requireAuth` has no in-handler backstop (#2580 deleted the dead `CSRF_ENFORCE_CENTRAL` branch, `lib/auth/middleware.ts:205-212`). See 03 § CSRF.

### Handler wrapper — `withApiRoute()` in `lib/api/with-api-route.ts:100`

Wraps the handler body and **pins one pooled connection for the whole request**
(#1615). This is load-bearing: `setTenantContext()` sets `app.current_tenant` /
`app.current_user` on that connection, and because the wrapper guarantees every
query and `db.transaction(...)` in the handler reuses _the same_ client, the GUC
is visible to all of them. Without the pin, a subsequent query could land on a
different pooled backend with no GUC set and (correctly) see zero rows. Rebuild
note: this pin is not an optimization, it is _how RLS sees the tenant_.

### Response shape

There is **no** single `{ok,data}` envelope. See 05 § Envelope for the three
coexisting shapes and the `apiError()` helper (`lib/api-error.ts:37`).

## Data access

- **Pool**: `lib/db/pool.ts:128 getPool()` → `new Pool(...)` (`:203`). A
  PgBouncer mode flag lives at `:41` (this host runs with `PGBOUNCER_ENABLED=true`
  in the preprod overlay; see 07 § Deploy).
- **Drizzle client**: `drizzle/db.ts`. `getDb()` builds
  `drizzle(getPool(), { schema })` (`:18-23`). The exported `db` is a **Proxy**
  (`:59-89`) that resolves to a per-pinned-`PoolClient` drizzle (`:38-45`) or the
  pool instance, and **intercepts `.transaction`** (`:73-84`) to re-apply
  `set_config('app.current_tenant'/'app.current_user', …, true)` from the current
  tenant carrier (PP-027). Rebuild note: keep that intercept — it is why a
  transaction started anywhere in a handler still carries the right GUCs.
- **`lib/db/client.ts`** is a thin compat shim re-exporting `getPool` plus raw
  `query` / `withTransaction` helpers.
- **Context helpers** (`lib/db/rls.ts`): `withTenantContext` (`:120`),
  `withUserContext` (`:282`), `withTrackingLookupContext` (`:267`),
  `withSecurityContext` (`:183-191`), `setImpersonationContext` (`:208`). The
  auth/credential helpers — `withAuthLookupContext`,
  `withAuthResolutionContext`, `withTokenIssueContext`,
  `withOAuthClientLookupContext` — are _defined_ in
  `lib/db/token-credential-context.ts` (`:90`, `:257`, `:225`, `:145`) and only
  re-exported from `rls.ts:32-41`, so `rls.ts` remains the canonical import path
  while the definitions live elsewhere; cite the symbol, not a `rls.ts` line.
  The other pre-auth context modules are _not_ re-exported — `portal-lookup-context.ts`,
  `form-capture-context.ts` and `unsubscribe-contact-context.ts` are imported
  straight from their own file (e.g. `app/api/unsubscribe/route.ts:30`).
  See 02/03 for what each SETs and why
  `withSecurityContext` is super-admin-scoped and must wrap the _smallest_
  possible statement set.
- **Reset on return**: every `app.*` GUC is cleared on connection checkout/return
  (`lib/db/pool.ts:241`, `RESET_TENANT_GUCS_SQL` at
  `lib/db/request-connection.ts:104` → issued at `:251`) and PgBouncer
  runs `server_reset_query='DISCARD ALL'` (`lib/db/rls.ts:10-17`). A leaked GUC
  across tenants is prevented at _three_ layers.

## Background work

- **Migrations runner**: `scripts/migrate.ts` (`npm run db:migrate`) reads the
  journal `drizzle/migrations/meta/_journal.json` and stamps the ledger
  `drizzle.__drizzle_migrations` (`scripts/migrate.ts:68,125,348-374`). See 02.
- **Cron / automations**: automation rows (`automations` table, 02) drive
  scheduled/triggered actions; the `run-automation` job on the Redis queue executes
  them (#3411 left one backend; #401's separate question of who _schedules_
  recurring automations — node-cron vs a beat — is still open). Not
  base-CRM-critical to _rebuild_ but the table shape is documented.
- **Guards** (CI hygiene, must exit 0 — see 07): `scripts/check-register-drift.mjs`,
  `scripts/check-register-coords.mjs`, `scripts/check-migration-rls-dml.mjs`,
  `scripts/check-migration-chain.mjs`, `scripts/check-migration-redeclarations.mjs`.

## Env surface (facts only; values never go in the repo)

Configured through `.env.local` / the preprod compose overlay. The base CRM
needs, at minimum: `DATABASE_URL` (see `.env.example`), session signing config,
`CSRF_ENFORCE_CENTRAL`, `TRUST_PROXY` (auth rate limiting depends on it —
`lib/client-ip.ts:14-22`), and `PGBOUNCER_ENABLED`. See 07 for the full ops list
and the DB-role/password realign that a fresh hotpatched DB requires.

## Sizing (so a rebuild budgets correctly)

Large repo. Re-measured at `33f0b7306`:

- **919 `*.test.*` files** under `tests/` — 867 in `tests/unit`, 39 in
  `tests/integration`, 12 in `tests/dashboard`, 1 in `tests/api`. Command:
  `git ls-tree -r --name-only HEAD -- tests | grep -E '\.test\.[^.]+$'`, split
  with `cut -d/ -f2 | uniq -c`. (Playwright `.spec.ts` files are not in it.)
- The unit run summed to **14,505 passed / 8 skipped / 2 failed** across four
  `--shard=n/4` legs when it was last run here (at `7330f2105`, four merges and
  four unit files short of today's tree — 915 files then, 919 now — so read it as
  an order of magnitude, not a rate). Both failures were
  `tests/integration/invite-rls-context-3182.test.ts`, which reaches a real
  enforced-RLS database, so treat them as environment-dependent — run `npm test`
  for the authoritative rate on the box you are on.
- **141 migration steps** (`drizzle/migrations/meta/_journal.json`, highest
  `idx` 140) spread over **282 `.sql` files** — 141 forward + 141 `.down.sql`.

`AGENTS.md:124-127` still carries the 2026-10-04 census (462 files, 425 unit /
25 integration / 11 dashboard / 1 elsewhere), i.e. roughly half of what is
actually on `main` now. The stale number to fix lives there, not here.

The _base_ CRM is a small subset of tables and routes; the rest is product
surface layered on the same substrate. 06-REBUILD-GUIDE isolates the minimum set.
