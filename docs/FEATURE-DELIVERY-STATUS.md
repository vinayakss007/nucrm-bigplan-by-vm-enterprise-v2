# Feature Delivery Status — What's Built vs. Not Built

**Generated:** 2026-08-29
**Source of truth:** Live GitHub issues (`vinayakss007/nucrm-bigplan-by-vm-enterprise-v2`), verified against the code.

> Purpose of this document: stop overstating. Older tracking files (e.g. `docs/issue-triage.md`,
> `PRE-LAUNCH-ISSUES.md`) carry **stale counts** — for example issue #641's "60/55/78/60" coverage
> numbers, which is where the recurring "55" comes from. That `55` is a **stale branch-coverage
> percentage baked into an old issue body**, not a count of remaining issues. Coverage on `main` is
> already `70/70/80/70` (`vitest.config.ts`).
>
> This file records the **honest** split: features that are **advertised/documented but NOT built**
> (keep open) versus work that is **actually fixed** (closed). It replaces guesswork with the live
> issue state.

---

## Headline numbers (live, verified via `gh api`)

| Metric                        | Count                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Open issues (excluding PRs)   | **69** (measured 28 Nov 2026 — re-run the command at the bottom; this number moves daily)                       |
| Closed issues (excluding PRs) | **607+**                                                                                                      |
| The recurring "55"            | **Not an issue count** — it is the stale `functions` coverage % from issue #641; real coverage is 70/70/80/70 |

Do **not** treat "55" as "55 issues left." Open counts drift as agents file work; always re-run the
`gh api` command at the bottom. Several open items are already done and pending closure.

---

## ❌ NOT BUILT — advertised / documented but not functional (keep OPEN)

These came out of the **promise-vs-delivery audit** (merged PR #1628, `fix: close
promise-vs-delivery gaps from the feature audit`). PR #1628 fixed the truly broken pieces and
**softened marketing copy** for the rest; the following capabilities are still genuinely missing and
remain tracked as open feature issues. Each is verified against the file named in its issue body.

| #     | Feature                | What's missing (verified 28 Nov 2026)                                                                                                                                                                    |
| ----- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #1119 | **Keyboard shortcuts** | Modal documents `G D`, `N C`, `Cmd+S`, `Cmd+E`, `Cmd+/` but no handlers exist for them; only `?` and `Cmd+K` work. No shortcut tests in CI.                                                               |

### Previously listed here, now SHIPPED (re-verified 28 Nov 2026)

Do not re-report these as missing. Each row names the evidence that replaced the stale claim:

| #     | Feature                                      | Evidence now                                                                                                                                                                       |
| ----- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1613 | Built-in e-signature (`InternalAdapter`)     | `lib/esignature.ts:238-259` — opaque externalId, status read from `signingRequests`, webhook rejected for internal provider; authenticated signer route exists.                       |
| #1614 | Scheduled report PDF / real attachment       | `app/api/cron/scheduled-report-delivery/route.ts:252-283` — `renderReportPdf`, `attachments: [attachment]`, `application/pdf`.                                                        |
| #1630 | Server-side PDF for quotes & invoices        | `app/api/tenant/quotes/[id]/pdf/route.ts:112` and `app/api/tenant/invoices/[id]/pdf/route.ts:218` return `application/pdf` by default.                                               |
| #1631 | Recurring-invoice generator                  | Cron registered in `vercel.json:80` and `deploy/cron/crontab:38`; route allocation scan verified in `tests/unit/invoice-number-allocation-4066.test.ts`.                              |
| #1632 | Multi-step approval chains                   | `lib/rbac/approval-workflows.ts:220-224` advances `currentStep` across approvers.                                                                                                   |
| #1633 | Segment dynamic membership + sequence sync   | `lib/segments/evaluate.ts:266` and `app/api/tenant/segments/[id]/members/route.ts:104`; sequence enrolment at `app/api/tenant/segments/[id]/enroll/route.ts:182`.                        |
| #1083 | Lead filters                                 | `components/tenant/leads-client-new.tsx:358-392` — source, assigned_to, lifecycle, tags and score-min/max filters all wired to query params.                                         |

**Rule going forward:** if a capability in this table is not shipped end-to-end, the marketing/landing
copy and in-app text must not claim it. Either build it (close the issue) or keep the softened copy.

---

## ✅ FIXED / CLOSED — do not re-report as open

Representative recently-closed items (of **607** closed total). These are done — treat any doc that
still lists them as "open" as stale.

| #               | Item                                                                              |
| --------------- | --------------------------------------------------------------------------------- |
| #1615           | Postgres RLS non-functional in default deploy — fixed                             |
| #1628 (PR)      | Promise-vs-delivery gaps: **Segments CRUD** added, plus copy corrections — merged |
| #1611           | Quote number `COUNT(*)+1` collision — fixed (concurrency-safe)                    |
| #1612           | Uncapped/negative pagination params — fixed                                       |
| #1194           | Services page modal hardcoded colors / dark mode — fixed                          |
| #1338 / #1339   | Missing `loading.tsx` / `error.tsx` routes — fixed                                |
| #1114           | Native confirm/prompt/alert replaced with themed components — fixed               |
| #1255           | No distributed locks on 16 of 21 cron jobs — fixed                                |
| #1325           | Bulk email sent sequentially instead of queued — fixed                            |
| #641 (coverage) | Coverage threshold already `70/70/80/70` on `main` — the source of the stale "55" |

---

## ⚠️ Stale docs to trust with caution

The following contain **out-of-date counts** and should be read alongside the live issue list, not
as authority:

- `docs/issue-triage.md` — "20 open issues" and the "60/55/78/60" numbers are stale (live open = 51).
- `docs/archived/PRE-LAUNCH-ISSUES.md` and `docs/archived/ISSUES.md` — archived 2026-09-26;
  kept for archaeology only, all items now tracked as GitHub issues.
- `docs/planning/*` — historical snapshots; keep for archaeology, not for current status.

For the current picture always run:

```bash
gh api "repos/vinayakss007/nucrm-bigplan-by-vm-enterprise-v2/issues?state=open&per_page=100" \
  --paginate --jq '.[] | select(.pull_request == null) | "#\(.number) \(.title)"'
```
