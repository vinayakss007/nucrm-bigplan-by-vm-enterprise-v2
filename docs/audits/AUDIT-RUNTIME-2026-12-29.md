# Runtime audit: all pages, 2026-12-29

Scope: running app (Next.js on :3001 behind nginx :3000), branch `fix/tenant-row-deadlocks`.
Method: (1) HTTP status for all 243 `page.tsx` routes, logged out; (2) headless Chromium on 168 `tenant/*` and `portal/*` routes, logged in as a fresh free-plan user, recording HTTP >=400, console errors and page crashes; (3) review of `nucrm.log` (477 error lines).
Not covered: super-admin pages (needs a super-admin login), mutations (create/edit/delete flows), mobile layouts, paid-plan behaviour. Dynamic `[id]` routes were hit with a zero UUID only.

## Result in one line
No page crashed and no route returned 5xx. The problems are runtime: database pool starvation and deadlocks, failed background jobs, silent UI failures, and rate limiting that blocks normal browsing.

## Issues, by priority

### P1. DB pool exhaustion and deadlocks under load (350 error lines on 2026-12-28)
- 87x `timeout exceeded when trying to connect` (pg-pool), 10x `Connection terminated due to connection timeout`.
- 78x `Failed query: begin`, 68x `set_config('app.current_tenant'...)` failing: same cause, no free connection.
- 53x deadlock `40P01` on `update tenants set current_contacts = current_contacts + 1` (contact create path). Every contact insert serialises on one `tenants` row. A fix is in progress on this branch (uncommitted edits in `contacts`, `leads`, `forms/submit`, `webhooks/inbound`, `booking/create`, `trash/restore`). Verify with a concurrent-insert test before merge.
- Impact: 500s on create/list endpoints under concurrent use.

### P1. Automation worker fails every HTTPS job: `self-signed certificate`
- 53x `[Automation Worker] Failed`, 74 lines mention it, jobs go to the DLQ (`run-automation`, e.g. job 25). Jobs that reach "completed" log `Automation undefined`, so the automation name is also not resolved.
- Likely cause: Node rejects a self-signed TLS cert on an outbound call (SMTP, webhook or the local S3 endpoint). Find the host, install the CA via `NODE_EXTRA_CA_CERTS`, do not disable TLS verification.

### P1. Redis is configured but not running
- `REDIS_URL=redis://127.0.0.1:6379`, nothing listens. 15x worker connection errors, 6x cache errors.
- Cache, queues and rate limiting then run degraded or per-process. Start Redis or unset `REDIS_URL` deliberately.

### P2. Rate limit blocks normal browsing (429)
- After roughly 60 page loads in about 4 minutes, every page shows 429 on `/api/user/preferences`, `/api/tenant/next-actions`, `/api/tenant/notifications`, `/api/tenant/announcements`, `/api/tenant/me`, `/api/tenant/onboarding/complete`. Dashboard then shows "Could not load dashboard data... Too many requests".
- Each page fires 4 to 6 shell calls, so one user spends the budget quickly. Cache or merge these calls, and key the limit per user with a higher shell budget. My crawl was faster than a human, so check the actual limit value.

### P2. `/tenant/services` silently shows empty data
- `app/tenant/services/page.tsx:93,99` request `contacts?limit=500` and `companies?limit=500`. The API caps `limit` at 200 and returns 400. The page shows "Contacts (0)" with no error.
- Fix: use `limit<=200` or paginate; surface the error.

### P2. Pages hang on "Loading..." when a module is not active
- `/api/tenant/quotes` returns 403 `Module not active: sales-quotes`; `/tenant/quotes` stays on "Loading quotes..." with no message or upgrade prompt.
- Same 403 for: tickets (`service-helpdesk`), automation, `ai/at-risk`, `ai/lead-warming`, `ai/activity`, chat, esignature, forms, leaderboards, sla, tax, sms, visitors. Pages are reachable from the sidebar but cannot work. Hide them in the nav or show an "Install module / upgrade" state. This is also where upgrade revenue is lost.

### P2. Module install fails
- `[ModuleRegistry] install error` and `[auto-install] Failed to install template module` for `core-crm`, `calculated-fields`, `sales-quotes`: `insert into "modules" ... on conflict do nothing` fails (log hides the DB code). New tenants then lack modules. Log the SQLSTATE; check grants/RLS on `modules`.

### P3. Detail pages with an unknown id render a blank shell instead of a 404
- contracts, custom-entities, invoices, orders, quotes, offers, subscriptions, tickets, kb articles: API returns 404, page body is only the nav. Show "Not found".
- `/tenant/forms/<id>/analytics` and `/tenant/forms/public/<id>`: navigation never reached network idle (30 s timeout) and request a non-existent `/tenant/forms/<id>` (404) and `/tenant/forms/public` (404) via prefetch. Broken links.

### P3. Redirect and wiring oddities
- `/tenant/onboarding` redirects to dashboard; `/tenant/integrations/connected` and `/webhooks` redirect to settings/integrations; `/tenant/industries` to settings/industry-templates; `/tenant/workflows` to automation. Fine if intended; confirm.
- `/portal/*` redirects to `/portal/login` when a staff session is used (expected).
- `app/portal/(protected)/page.tsx` has no page, so `/portal/(protected)` is 404 (harmless route-group name, but `/portal` itself should be checked).
- Text "NaN" appeared in the body of `/tenant/settings/general`, `/tenant/settings/hierarchy`, `/tenant/industries`, `/tenant/docs`. Possibly a false positive (word match); inspect.

### P3. Performance
- `/tenant/companies` 9.5 s to idle, `/tenant/email-templates` 0.7 s server time. Everything else under 3 s.

### P3. Email and config
- Alerts could not send: `SUPER_ADMIN_EMAIL is not set` (now set in `.env.local`, restart needed), SMTP `127.0.0.1:1025` refused (no mail catcher), "No database backup has ever been run".
- AI calls: 6x lead-scoring timeouts, 4x sentiment "reasoning exhausted max_tokens". Raise `max_tokens` for reasoning models.
- Old (Dec 21-26) errors: `email_threads` missing table (42P01), `forms`/`notifications` soft-delete denied (42501). Not seen on Dec 28-29; confirm migrations are applied.

### Hygiene
- Working tree has `.next`, `.next-fix`, `.next-fix4/5/6` build dirs and a 800 KB `nucrm.log` (ignored by git, but waste disk).
- Test data created by this audit: user `audit-bot@example.com`, workspace "Audit WS". Delete when done.

## Not tested
Super-admin area (30 pages), billing checkout with Stripe/Razorpay, e-mail delivery, mobile view, accessibility.

## Status after fix pass (same day)

Corrections to the findings above, after reading the code:
- **Rate limit (P2):** reads are limited to 300/min per user (`proxy.ts`). My crawl exceeded that; a person would not. Not a product bug. Closed.
- **"Loading..." pages and blank detail pages (P2/P3):** the pages already render error and "not found" states. They looked stuck because TanStack Query retried 4xx answers twice with backoff. Fixed below.
- **Module install failure (P2):** `lib/modules/registry.ts` no longer inserts into the global `modules` table, so the log lines are from older code. Closed; seed the `modules` table in production.
- **forms `_rsc` 404s:** prefetch of parent segments that have no page (`/tenant/forms/[id]`, `/tenant/forms/public`). Noise, no user impact.

Fixed on branch `fix/runtime-audit-2026-12-29` (commits 3231f0da8, ceb3b9c81):
- `lib/query/client.tsx`: no retry on 4xx responses.
- `app/tenant/services/page.tsx`: `limit=500` changed to `limit=200` (API maximum) for contacts and companies.
- `worker.ts`: automation job logs show the event instead of "Automation undefined".
- `lib/ai/sentiment.ts`: `max_tokens` 256 -> 1024.

Verification: `tsc --noEmit` clean; full unit suite 1528/1532 files pass, the 4 failures were one stale URL in a test (fixed) and 3 timeouts under parallel load that pass alone and on the base branch.

Fixed elsewhere (other commits on `integration/all-fixes`), verified here:
- Tenant-row deadlocks (1f3304740): 40 concurrent `POST /api/tenant/contacts` -> 40x 201, 0 deadlocks, 0 pool timeouts, `tenants.current_contacts` = 40.
- Redis now running; worker logs no errors in the last 30 min; no self-signed errors since 2026-12-28; daily backup ran 2026-12-29 03:00.

Still open before production (need the owner's accounts or decisions; checked on the host 2026-12-29 against `deploy/LAUNCH_RUNBOOK.md`):
- §2 Domain + TLS: no certificate, port 443 closed; the app is served over plain HTTP on 80 and 3000.
- §1 Firewall: ufw allows 3000/tcp from anywhere (the runbook allows 22/80/443 only).
- `APP_URL=http://localhost:3000` in `.env.production.local`: links in emails would point at localhost. Set it to the public HTTPS URL.
- §6 Email: SMTP goes to Mailpit (a local sink). Needs a real provider (Resend/SES/Brevo) with SPF/DKIM/DMARC.
- §5 Sentry: `SENTRY_DSN` empty, so production errors are only in local logs.
- File storage: s3rver on the same disk (interim). Move to managed S3-compatible storage.
- Workflow gap G8 (industry flows) and automation actions that create records: see `WORKFLOW-CONNECTIVITY-2026-12-29.md`.
