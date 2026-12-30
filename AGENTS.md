# Project Agent Rules

> **New here? Start with the agent onboarding hub:**
> [`docs/agent-plans/README.md`](./docs/agent-plans/README.md) — it links the
> **Project Map**, **Maintenance Plan**, and **Feature Addition Plan** so any
> agent gets the full picture before touching code. Before your first push,
> also read [`docs/agent-plans/AGENT_GUARDRAILS.md`](./docs/agent-plans/AGENT_GUARDRAILS.md)
> — the pre-push gate, dedupe protocol, and the recurring fix/break failure
> modes it exists to stop. This file (`AGENTS.md`)
> remains the source of truth for the **mandatory PR policy and live deploy
> facts** below.

## PR Policy (MANDATORY)

1. **NEVER commit or push directly to `main`** — always create a feature branch and PR
2. **Branch naming**: `fix/<short-description>` (e.g., `fix/touch-targets`)
3. **PR base**: always target `main`
4. **Test after EVERY fix**: run `postman/full-test-suite.sh` and verify 100% pass rate before pushing
5. **One issue per PR** — keep PRs focused and reviewable
6. **Close the tracked issue from the PR body** — put `Closes #N` (or `Fixes #N` /
   `Resolves #N`) on its own line in the PR description. GitHub only auto-closes on
   keywords in the **body text**: a title like `fix(#N)` does **not** close the issue,
   and neither does a number written inside an HTML comment. This is not cosmetic —
   without it the fix merges and the issue stays open, leaving a phantom backlog.
7. **Adding a guard alias requires census bookkeeping in the same PR** — the docs
   register pins `ci.yml` line coordinates and `guard:coords`/`guard:citation-bounds`
   check them, so **chain the new `npm run guard:X` onto an existing `run:` line**
   rather than adding a new step (which shifts every cited line below it). Then
   update, in that same PR: `docs/README.md`'s guard list and totals, and the
   hardcoded counts in `tests/unit/guard-census-3412.test.ts`,
   `tests/unit/seed-credential-contents-3281.test.ts`,
   `tests/unit/prod-seed-refusal-3282.test.ts` and
   `tests/unit/app-role-count-blindness-3280.test.ts`. Skipping this turns CI red
   (it happened on #3723, #3775 and #3779).
8. **Green = mergeable (fully-auto merge, #4464)** — `main` is protected by the
   `main-green-only` ruleset: a PR is required with **0 approvals**, and all 22
   `ci.yml` jobs plus `Codacy Security Scan` are required status checks. Enable
   squash auto-merge at PR creation (`gh pr merge <number> --auto --squash`);
   GitHub then merges the PR itself the moment every required check is green —
   there is no separate human merge step, and a red PR can never merge. Hold a
   PR by leaving it as a **draft** or running
   `gh pr merge <number> --disable-auto-merge`. Never merge by hand, never
   force-merge, never merge red (the ruleset refuses it anyway). External-bot
   checks (CodeRabbit, Codacy tool sub-checks) are deliberately not required.
   **Until that ruleset actually exists** (admin-only settings; agent tokens
   get 403 — commands in #4464), do **not** enable auto-merge yourself:
   `gh pr merge <n> --auto --squash` then merges _instantly_ with no checks
   gating it (#4465). Instead `.github/workflows/auto-merge.yml` enables it
   only after verifying every required check is green on the head SHA
   (#4469); hold a PR with a draft or the `no-auto-merge` label.

## Completed (Merged PRs #537–#551)

| PR   | Description                                                          |
| ---- | -------------------------------------------------------------------- |
| #537 | `fix(#496)` — migration safety: dry-run, --yes flags                 |
| #538 | `fix(#120)` — Zod validation on 8 critical API routes                |
| #539 | `fix(#469)` — dashboard empty state with real queries                |
| #540 | `fix(#409)` — remove unsafe JWKS fallback                            |
| #541 | `fix(#429)` — main follow-ups list page                              |
| #542 | `fix(#490)` — lead-to-contact Convert dialog                         |
| #543 | `fix(#495)` — offer send confirmation dialog                         |
| #544 | `fix(#492)` — module disable confirmation dialog                     |
| #545 | `fix(#489)` — form publish/unpublish confirmation dialog             |
| #546 | `fix(#488)` — superadmin impersonation confirmation dialog           |
| #547 | `fix(#491)` — bulk email send confirmation dialog                    |
| #548 | `fix(#493)` — pagination for forms, notifications, tickets           |
| #549 | fix: restore missing JSX closing tags in forms page                  |
| #550 | `feat(#430)` — Products CRUD API (GET/POST/PATCH/DELETE)             |
| #551 | `fix(#216 HP-4)` — replace 20 silent catch blocks with console.error |

## Pending (Awaiting Review — PRs #552–#553)

| PR   | Branch                         | Description                                                                                          |
| ---- | ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| #552 | `fix/infra-missing-re-exports` | Add missing re-exports to `drizzle/schema/infra.ts` (build was failing with 6 missing export errors) |
| #553 | `feat/start-clean-script`      | Add `start-clean.sh` — single-command bootstrap: build → migrate → seed → start                      |

## Agent 1 vs Agent 2 Task Division

### Agent 1 = Critical / Security / Infrastructure

Handles anything marked CRITICAL, security-related, or infrastructure stability:

| #    | Issue                                                              | Effort | Status                |
| ---- | ------------------------------------------------------------------ | ------ | --------------------- |
| #680 | Add optimistic concurrency guard on all entity updates             | Large  | Open                  |
| #685 | Wrap remaining 36 multi-table writes in db.transaction()           | Large  | ✅ Batch 1 in PR #714 |
| #667 | Fix 75 expect(true).toBe(true) assertions + E2E test cleanup       | Medium | Open                  |
| #661 | Fix audit filters, session invalidation, notification delivery     | Medium | Open                  |
| #658 | Fix deal creation (stage_name vs stage), tax rate, custom fields   | Medium | Open                  |
| #666 | Add API route tests, E2E auth tests, tenant isolation tests        | Large  | Open                  |
| #663 | Fix S3 backup env var mismatch, email rate limits, audit hash race | Medium | Open                  |
| #656 | Fix Docker: root user, legacy-peer-deps, .dockerignore, standalone | Medium | Open                  |
| #653 | Fix metrics collection, sync file logging, Grafana labels          | Medium | Open                  |
| #652 | Add rate limiting on PATCH/DELETE/GET endpoints                    | Medium | Open                  |
| #657 | Fix CSP unsafe-eval/inline, missing X-Powered-By, sanitization     | Medium | Open                  |
| #683 | Add table/column allowlist for dynamic SQL identifiers             | Medium | Open                  |
| #682 | Fix migration journal — duplicate idx entries and gaps             | Medium | Open                  |
| #688 | Agent Task Division epic — track & coordinate                      | Epic   | Open                  |

### Agent 2 = Features / Enhancements / UI

Handles high/medium priority feature work, frontend, and UX issues:

| #    | Issue                                                        | Effort | Status |
| ---- | ------------------------------------------------------------ | ------ | ------ |
| #665 | Fix data tables double-fetch on search, stale selectedIds    | Medium | Open   |
| #664 | Fix contacts page wasted DB query, cross-tenant leak, layout | Medium | Open   |
| #655 | Fix API response format inconsistency, accessibility gaps    | Medium | Open   |
| #654 | Add loading.tsx (126 pages) and error.tsx (94 pages)         | Large  | Open   |
| #440 | Quote/invoice email-send + PDF download                      | Medium | Open   |
| #431 | Quote-to-invoice conversion + PDF generation                 | Medium | Open   |
| #433 | Contract renewal reminders + expiry automation               | Medium | Open   |
| #435 | Customer self-service portal (tickets + invoices)            | Large  | Open   |
| #436 | Embeddable form JS widget + form analytics                   | Large  | Open   |
| #450 | Superadmin dashboard enhancements                            | Medium | Open   |
| #451 | Data explorer: visual query builder + CSV export             | Large  | Open   |
| #465 | Bulk actions on list pages                                   | Medium | Open   |
| #482 | Bulk select-all matching                                     | Small  | Open   |
| #158 | Notification system + hydration + dashboard fixes            | Medium | Open   |
| #152 | Follow-Up Intelligence system                                | Large  | Open   |
| #154 | AI Auto-Follow-Up opt-in + autonomous cron                   | Large  | Open   |
| #684 | Add deletedAt soft-delete to super_admin_audit_logs + email  | Small  | Open   |

### Low Priority / Backlog

| #    | Issue                                 | Effort |
| ---- | ------------------------------------- | ------ |
| #462 | Performance optimization              | Large  |
| #461 | Mobile/PWA support                    | Large  |
| #460 | i18n support                          | Large  |
| #422 | 25+ files exceed 500 lines (refactor) | Large  |
| #401 | BullMQ vs pg-boss redundancy          | Medium |
| #399 | Consolidate planning docs             | Small  |
| #239 | MCP testing infrastructure            | Large  |
| #219 | Schema migration split                | Medium |
| #173 | Real-time alerting                    | Large  |
| #98  | Prometheus metrics                    | Medium |
| #93  | RequestId logging                     | Small  |

### Overlap Rules

- Agent 1 takes CRITICAL/security first
- Agent 2 takes feature/enhancement work
- If unsure, ask before starting — no duplicate work
- Last updated: 2026-07-19

## Other Context

- **DB**: read the connection string from `DATABASE_URL` (see `.env.example`) — never hardcode credentials here
- **App**: this repo is **public** — live URLs and logins do not belong in it. The current host comes from the `DEPLOY_HOST` secret (or `curl -s ifconfig.me` on the box). Test users for local dev are created by `npm run seed:dev` (see `docs/API-TESTING-GUIDE.md`); anything that was documented here before has been removed under #2302 and those old values must be treated as public and rotated
- **Sign in**: no production or preproduction credentials live in this file, by policy
- **Build**: `npm run build` succeeds (needs ~5min, large project)
- **Tests**: 462 files matched by `find tests -name '*.test.*' | wc -l` — 425 under `tests/unit`, 25
  under `tests/integration`, 11 under `tests/dashboard`, 1 elsewhere. Playwright e2e specs are `.spec.ts`
  and are not in that count. Re-measured 2026-10-04; the "160/160 across 6 files" this line used to carry
  predates the suite by weeks and is not a current pass rate — run `npm test` for that.
- **Seed**: `npm run seed:dev` or `npm run start-clean` (auto-seeds). Both need `SEED_PASSWORD` (#3281) —
  there is no committed default, and the seeded account is a platform super admin, so treat that
  password as a production credential wherever the seed has run.
- **Destructive database commands are gated (#3282)**: `npm run db:state` first — it reads the target's
  contents and says `EMPTY` / `SEEDED` / `POPULATED`, and never prints the credential in `DATABASE_URL`.
  `npm run db:drop` / `db:reset` (drop `public` CASCADE) and `npm run db:seed:from-empty` (the old
  `prod:seed`, renamed because that name invited a wipe of a live database) refuse to run unless you pass
  `--yes` / `--confirm`, or set `NUCRM_ALLOW_PROD_SEED=1` / `NUCRM_ALLOW_DROP=1`; they also refuse a
  `POPULATED` target and a non-interactive run without the flag. The gate is `scripts/seed/destructive.ts`,
  and counting rows is not evidence for it — under FORCE RLS an unprivileged count answers 0 on a full
  database (#3280), which is why the counts are read inside `set_config('app.is_super_admin','true',true)`.
- **Migrations**: `npm run db:migrate` (proper Drizzle migrations, not `drizzle-kit push`)

### Deploy (IMPORTANT — read before touching deploy)

- **Two topologies, and this line used to conflate them.** On **this** host the app runs in **Docker**:
  `nucrm-app`, `nucrm-nginx` and `nucrm-pgbouncer` are live containers (`docker ps --format
'{{.Names}}'`), started from `deploy/docker-compose.production.yml` +
  `deploy/docker-compose.preprod.yml`, `pm2` is **not installed** here (`command -v pm2` finds nothing),
  and `PGBOUNCER_ENABLED=true` is set in the preprod overlay, so pooling is on. The **production VM**,
  described by `.github/workflows/deploy.yml`, is a different shape: pm2 (`nucrm-prod`, `next start` on 3099) with a `git checkout --force` rollout and a `127.0.0.1:3099/api/health` gate. The previous
  version of this line said "app runs via pm2, **NOT Docker**", which broke any agent working here: it
  went looking for a pm2 process that does not exist on this machine and concluded the app was down.
  Assume Docker unless you have positively confirmed you are on the production VM.
- **The deploy host is not this machine.** This repo lives at `/srv/nucrm`; the path this line used to
  name, the VM deploy user&apos;s home directory, does not exist here (`ls` it). The Deploy workflow
  (`.github/workflows/deploy.yml`) SSHes to the production VM, checks out the CI-tested commit,
  `npm ci` + `npm run build`, `pm2 restart web`, gates on `127.0.0.1:3099/api/health`, rolls back on
  failure, then returns that repo to `main` — all of which happens over there, not here.
- **VM external IP is EPHEMERAL** — changes on every reboot. Host, SSH user and key live in the `DEPLOY_HOST`, `DEPLOY_USER` and `DEPLOY_SSH_KEY` secrets consumed by `.github/workflows/deploy.yml` — never record them here. When the deploy fails with `dial tcp ...:22: connection refused/timeout`, run `curl -s ifconfig.me`, then `gh secret set DEPLOY_HOST --body "<new-ip>"`.
- Deploy history: 200+ runs, 0 successes before 2026-08-01. Fixed: compose file invalid (duplicate `loki` service from bad merge 64085d44 + missing `pgdata` volume), deploy script targeted a nonexistent `app` Docker service (it's pm2, service name `web` in compose), stale `DEPLOY_HOST`, wrong SSH action input (`command_timeout`, not `timeout`).
- **The deploy's `git checkout --force <sha>` can leave this repo in detached HEAD** — run `git checkout main && git pull` after a deploy finishes if you see `## HEAD (no branch)`. The fixed script now returns to main automatically.
- A reboot killed the app before pm2 auto-start was configured (2026-08-01); after any reboot, verify `curl -s 127.0.0.1:3099/api/health` and restart `pm2 start /usr/bin/bash --name nucrm-prod --cwd ~ --node-args "--max-old-space-size=2048" -- -c "npx next start -p 3099"` if down (run on the VM as the deploy user).
- Never run two `npm run build`s concurrently — they corrupt `.next` (module-not-found `.external` errors); always `rm -rf .next` before a clean rebuild.

## Workflow Per Fix

```
1. git checkout main && git pull
2. git checkout -b fix/<description>
3. Make changes
4. Run test suite: bash postman/full-test-suite.sh
5. Verify 100% pass (0 failures)
6. git add -A && git commit -m "fix: <description> (Issue #290 Fix #N)"
7. git push origin fix/<description>
8. Create PR via GitHub API targeting main
9. Do NOT enable auto-merge by hand until the `main-green-only` ruleset exists
   (it would merge instantly, ungated — #4465). The auto-merge enabler workflow
   (#4469) turns squash auto-merge on by itself once every required check is
   green; never merge by hand, never merge red. Hold a PR with a draft or
   the `no-auto-merge` label
```

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
