# Dev / Prod local baseline + error report — 2026-12-01

Branch: `fix/dev-prod-error-baseline` (no commits pushed; `main` untouched).

## 1. What was set up locally

- Cloned `vinayakss007/nucrm-bigplan-by-vm-enterprise-v2` into `/root/nucrm-bigplan-by-vm-enterprise-v2`.
- Installed PostgreSQL 18 (`apt-get install postgresql postgresql-contrib`), cluster `18/main` on `127.0.0.1:5432`.
- Created role `nucrm` / database `nucrm`; `npm run db:migrate` applied **153 journal entries**, verified **313 RLS policies over 228 RLS-enabled tables**.
- Installed dependencies with `npm ci` (1218 packages).
- Created gitignored env files with **identical key sets**:
  - `.env.local` — dev (no `NODE_ENV` key; Next sets it).
  - `.env.production.local` — prod-shaped (`NODE_ENV=production`), loaded by Next for production build/start.
- Both files use locally generated secrets. Third-party placeholders from `.env.example` (`RESEND_API_KEY`, `S3_*`, `STRIPE_*`, `EXCHANGE_RATE_API_KEY`, the fake Sentry DSNs) were deliberately **left empty** so the app behaves like a clean install. No real credentials are present on this machine.
- First platform Super Admin created via `/api/setup/create-admin`: `admin@example.com` / workspace `Acme` (local dev only; login verified 200). Password changed through `PATCH /api/user/password` to a simple policy-compliant value.
- Browser access uses an nginx reverse proxy (`/etc/nginx/conf.d/nucrm-local-proxy.conf`) listening on both **80** and **3000**, forwarding to the dev server on 3001 and setting `X-Forwarded-For`/`X-Real-IP`. URLs: `http://209.151.145.65` and `http://209.151.145.65:3000`. The default nginx site on port 80 was disabled (it showed "Welcome to nginx!") and the pre-existing Scanly QR app that held port 3000 was stopped with the user's confirmation. This proxy is required because `TRUST_PROXY=true` makes auth-scoped routes fail closed when no client IP header is present. Direct API calls to 3001 still need an explicit `X-Forwarded-For: 127.0.0.1`.

### Intentional dev/prod differences

| Variable              | Dev                                                                          | Prod local               | Real production host                  |
| --------------------- | ---------------------------------------------------------------------------- | ------------------------ | ------------------------------------- |
| `NODE_ENV`            | unset (Next sets `development`)                                              | `production`             | `production`                          |
| `DATABASE_SSL`        | `false`                                                                      | `false`                  | `true` + `sslmode=require`            |
| `TRUST_PROXY`         | `true` (browser login via nginx on 3000; direct API needs `X-Forwarded-For`) | `false` (direct port)    | `true` behind nginx                   |
| `COOKIE_SECURE`       | `false`                                                                      | `false` (http localhost) | `true`                                |
| `SENTRY_*`            | off                                                                          | off                      | real DSN/org/project/token            |
| `GITHUB_ISSUES_TOKEN` | empty                                                                        | empty                    | fine-grained PAT with `Issues: write` |

Keeping `NODE_ENV` out of `.env.local` matters: `deploy/scripts/infra-readiness.sh` sources that file, and a `NODE_ENV=development` line there silently demoted its production firewall failures to warnings (this caused two test failures — see below).

## 2. Error sweep results

| Check                              | Result         | Notes                                                                                                                                                                                                                                                   |
| ---------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                | PASS           | 0 TS errors; script typecheck floor 0.                                                                                                                                                                                                                  |
| `npm run lint`                     | PASS           | 0 errors.                                                                                                                                                                                                                                               |
| `npm run guard:*` (52 scripts)     | PASS           | 50 pass directly; `guard:audit` passes when fed `npm audit --json`; `guard:running-config` skipped via documented `RUNNING_CONFIG_ALLOW_EMPTY=1` because Docker is not installed here.                                                                  |
| `npm run build`                    | PASS           | First attempt OOM'd at V8's default ~2 GB heap during Next's TypeScript phase. Clean rebuild with `NODE_OPTIONS=--max-old-space-size=6144 NODE_ENV=production npm run build` succeeded. Warning only: custom `Cache-Control` on `/_next/static/:path*`. |
| `npm run test:unit`                | 1 failure left | Initial run: 6 failures / 5 files, 18,011 passed. After env hygiene: 5 fixed, 1 genuine repo defect remains.                                                                                                                                            |
| Dev smoke (`npm run dev` :3101)    | PASS           | `/api/health` → `db: connected`, `schema_ready: true`.                                                                                                                                                                                                  |
| Prod smoke (`npm run start` :3100) | PASS           | Same health payload; `sentry: "not configured"` (expected — no DSN). Expected local warnings: no email provider, `TRUST_PROXY=false`.                                                                                                                   |

### 6 unit-test failures found and their status

1. `deploy-host-verification-3268.test.ts` — expected the "S3 not configured" error to name `S3_BUCKET`, got "unknown configuration gap". **Fixed** by blanking placeholder `S3_*` values in `.env.local` (the placeholders made the config look complete).
2. `email-service-extended.test.ts` — expected "No email provider configured", got "API key is invalid". **Fixed** by blanking `RESEND_API_KEY=re_xxxxxx`.
3. `superadmin-backups-rls-context.test.ts` — resolved credentials came from `S3_ACCESS_KEY_ID=your-access-key` instead of the test's `S3_ACCESS_KEY`. **Fixed** by blanking the placeholder credentials.
4. `firewalld-backend-1036.test.ts` — firewall exposure returned exit 0 instead of 1. **Fixed** by removing `NODE_ENV=development` from `.env.local` (see above).
5. `firewalld-backend-1036.test.ts` — stopped-firewalld case, same root cause. **Fixed**.
6. `register-drift-screen-2416.test.ts` — **STILL FAILING, genuine pre-existing repo drift.** `docs/infra/PREPROD-ISSUE-REGISTER.md` has 20 citations whose line numbers still resolve but whose content changed. `guard:coords` cannot see this; `guard:register-drift` can.

### The remaining defect: 20 stale register pointers

All in `docs/infra/PREPROD-ISSUE-REGISTER.md` (then → now):

| reg            | file:line                                              | written as                                                | now reads                                                   |
| -------------- | ------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------- |
| 155, 423, 4488 | `app/lead-capture/page.tsx:32`                         | `<SimpleLeadForm />`                                      | `} catch (err) {`                                           |
| 304, 424, 4542 | `lib/automation/engine.ts:103`                         | `metadata: enrichedData,`                                 | `errorMessage: actionFailures.length > 0 ? ...`             |
| 1547           | `lib/automation/engine.ts:107`                         | `captureError(err, ...)`                                  | `} catch (err) {`                                           |
| 419, 4081      | `app/api/tenant/plugins/webhook/[id]/route.ts:75`      | `const [plugin] = await tx`                               | `.limit(1);`                                                |
| 419            | same file:104                                          | `const verified = verifyWebhookSignature(...)`            | comment about `authorization` echo                          |
| 2042           | `app/superadmin/settings/page.tsx:314`                 | `const d=await r.json(); toast.success(...)`              | `await confirmThen('Run cleanup ...')`                      |
| 2184           | `lib/auth/api-key.ts:197`                              | `tenantId,`                                               | `.values({`                                                 |
| 2521           | `lib/db/migration-safety.ts:214`                       | `const client = await pool.connect();`                    | `throw new Error('lockTimeoutMs must be ...')`              |
| 2573           | `app/api/cron/subscription-renewal-check/route.ts:172` | retry comment                                             | `}));`                                                      |
| 2600           | `lib/ai/sentiment.ts:165`                              | `export async function analyzeSentimentForContact(`       | comment about #4067                                         |
| 4065           | plugins webhook route:100                              | `if (!plugin.webhookSecret && NODE_ENV === 'production')` | `await logError({ ... 'plugins webhook parse error' ... })` |
| 4074           | plugins webhook route:53                               | `if (isRateLimited(id)) {`                                | `if (!isWebhookTimestampValid(...)) {`                      |
| 4191           | `tests/unit/portal-auth.test.ts:75`                    | `it('returns null for an invalid/expired token ...')`     | `lookups.token = [tokenRow];`                               |
| 4491           | `components/shared/simple-lead-form.tsx:47`            | `body: JSON.stringify({`                                  | comment about #3408                                         |
| 4495           | `components/shared/simple-lead-form.tsx:13`            | `export default function LeadCaptureForm() {`             | `export default function LeadCaptureForm({`                 |

Fix by re-pinning each coordinate against the current tree and keeping the superseded number in a dated correction comment (as #2416 does) — or, only for drift genuinely waiting on another PR, add a reasoned entry to `scripts/register-drift-allowlist.json` in a reviewed PR.

Secondary cleanup (non-failing): `guard:audit` reports one baseline entry that no longer reproduces — `GHSA-FC5Q-39XC-VJPF` — which can be pruned from `scripts/audit-baseline.json`.

## 3. Error reporting to Sentry + GitHub — already implemented

No new code was needed. The repo already has:

- `sentry.{server,client,edge}.config.ts`, PII scrubbing (`sentry-pii-scrub.ts`) and data-collection defaults (`sentry-data-collection.ts`).
- `lib/errors-server.ts` → `logError()` forwards **the same structured error** to Sentry (`forwardToSentry`), Loki (`forwardToLoki`) and GitHub issues (`forwardToGitHubIssue`). The raw error is not sent: it uses the redacted/truncated message, carries `requestId`, `context`, `tenantId`, `userId`, `requestUrl` and method, and all sinks are best-effort (never break the caller).
- `lib/errors/github-issue.ts` (#3269): files one issue per distinct error, fingerprinted by `message + context`, deduped in-process for 12 h and by searching GitHub for an open issue carrying the marker `<!-- nucrm-error-fingerprint:... -->`; labels `automated-error`, 8 s timeout, never throws. The beta 🐛 button (`app/api/bug-report/route.ts`) uses the same GitHub config.

To turn it on, set in the runtime env of **each** process (web, worker, cron, realtime):

```bash
# Sentry
SENTRY_DSN=https://<key>@<org>.ingest.sentry.io/<project>
NEXT_PUBLIC_SENTRY_DSN=<same DSN>
SENTRY_ORG=<org>; SENTRY_PROJECT=<project>; SENTRY_AUTH_TOKEN=<token>
SENTRY_DISABLE=false          # or remove the key
SENTRY_ENABLE=true
SENTRY_ENVIRONMENT=production # NEXT_PUBLIC_SENTRY_ENVIRONMENT=production
SENTRY_RELEASE=<git sha>      # NEXT_PUBLIC_SENTRY_RELEASE=<git sha>

# GitHub issue filing
GITHUB_ISSUES_TOKEN=<fine-grained PAT, Issues: write on this repo>
GITHUB_ISSUES_REPO=vinayakss007/nucrm-bigplan-by-vm-enterprise-v2
GITHUB_ISSUES_MIN_LEVEL=error # warning | error | fatal
```

With no DSN/token (this machine) filing is a genuine no-op and `/api/health` reports `sentry: "not configured"`. Note `gh` is not installed here and no token is present, so this baseline report has **not** been filed as a GitHub issue; supply the PAT and it can be posted, or let `logError` file runtime errors automatically.

## 4. Incremental deployment — explanation only (no code changes)

The intended path is one small PR → one deploy of the CI-tested SHA, not a big-bang release:

1. Work on `fix/<description>`; never push to `main`. Open a PR targeting `main` with `Closes #N` in the body. Run `postman/full-test-suite.sh` to 100% before pushing.
2. CI (`.github/workflows/ci.yml`) runs typecheck, lint, guards, unit tests and build. Only a green commit is deployable.
3. `.github/workflows/deploy.yml` resolves that exact SHA, checks SSH reachability, then (on the **production VM**, not this machine) aborts immediately if the host is not the pm2/git-checkout topology.
4. On the VM: `git checkout --force <sha>` in `$HOME/nucrm-bigplan-by-vm-enterprise-v2`, pin `SENTRY_RELEASE` / `NEXT_PUBLIC_SENTRY_RELEASE` to that SHA in `.env.local`, `npm ci`, `npm run build`.
5. Run `scripts/deploy-migrate.ts --yes` — forward-only migrations run between checkout and build so code never meets an unmigrated schema.
6. Restart the pm2 app (`nucrm-prod` or `web`) with `--update-env`, then restart worker/cron/realtime. Gate on `127.0.0.1:<port>/api/health` **plus** a prod-mode 404 on an HMR path (proves `next start`, not `next dev`). On any failure it checks out the previous SHA, re-pins Sentry release, rebuilds, restarts and re-gates — automatic rollback.
7. Incrementality comes from doing this per commit/PR: each deploy carries only that PR's migration + code, health-gates the rollout, and tags Sentry events with the SHA so a regression is attributable. GitHub issues filed by `logError` become the human work queue.
8. Two topologies must not be mixed: the Docker/Compose host uses `deploy/scripts/deploy.sh` (nginx + two app replicas + worker + Postgres + Redis + MinIO) and `RUNNING_CONFIG_ALLOW_EMPTY` must **not** be used there; the pm2 VM uses the workflow above. `DEPLOY_HOST` is an ephemeral IP — update the secret after a reboot.

## 5. Open items / next actions

- Re-pin the 20 register pointers (the only remaining test failure).
- Prune the stale audit baseline entry `GHSA-FC5Q-39XC-VJPF`.
- Supply Sentry + GitHub credentials to enable runtime error reporting; keep them out of the repo.
- For a real prod host, flip the four #3279 variables (`NODE_ENV=production`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`, `DATABASE_SSL=true` with `sslmode=require`) and run `npm run prod:preflight`.
- Nothing here has been committed or pushed.
