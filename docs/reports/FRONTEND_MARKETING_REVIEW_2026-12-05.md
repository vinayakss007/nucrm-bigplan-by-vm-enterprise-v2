# Frontend Marketing Review — What We Promise vs. What We Ship

**Document type:** Review document
**Date:** 2026-12-05 (Saturday)
**Scope:** NuCRM frontend marketing (`app/(marketing)/`, `components/marketing/`, `lib/marketing/*`) vs. actual implementation (`app/`, `app/api/`, `app/tenant`, `app/portal`, `app/superadmin`, `app/p*`, `lib/*`, `drizzle/*`, `public/*`, `scripts/seed-dev.ts`, `worker.ts`, `proxy.ts`, `instrumentation-client.ts`, `sentry-*`, `EXPERT-AUDIT-REPORT.md`, `AGENTS.md`, `SECURITY.md`, `ARCHITECTURE.md`, `docs/*`)
**Product:** NuCRM — multi-tenant enterprise SaaS CRM by **abetworks**; Next.js 16 (App Router, React 19), TypeScript 5.9, PostgreSQL + Drizzle ORM, Zod 4; ~215 DB tables; ~524 `app/api` routes; ~233 `page.tsx` (~152 in `app/tenant`); 20 built-in modules.

---

## 0. How this was checked (method + honesty)

- **Copy is data.** Marketing copy isn't hand-written JSX; it's structured data in `lib/marketing/`, rendered by `app/(marketing)/**` + `components/marketing/**`. `app/(marketing)/page.tsx` is a composition root. Brand + stats in `lib/marketing/site.ts`.
- **Stated editorial guardrails.** Security page header: _"Only describe controls that exist in the product today…security pages are read by people whose job is to catch overstatement"_ (`lib/marketing/security.ts:9-13`). `/compare` house rules: _"Say something genuinely true about competitor…Only claim NuCRM capabilities that actually ship…compare capability and packaging, never internal technology…competitor packaging changes often, review quarterly"_ (`lib/marketing/compare.ts:9-15`). `site.ts` policy comment: every claim "must be traceable to something that actually ships." `lib/marketing/features/catalog.ts`: _"Mirrors the module and feature inventory that ships in the product."_ `lib/marketing/modules.ts`: add-on prices/plan availability "taken from the module manifests that ship in the product (lib/modules/registry.ts)." **No automated test re-verifies copy against code.**
- **But nothing here is runtime proof.** This is **static analysis of this repo snapshot**; nothing was executed; **no live database**; **production `plans` rows, `tenant_modules.manifest.pricing`, `forceEnabled`, `STRIPE_PRICE_*`, env (`USAGE_LIMITS`, `ENCRYPTION_KEY`, `STRIPE_*`, `SENTRY`, `NEXT_PUBLIC_*`, `DEFAULT_TRIAL_DAYS`, `NEXT_PUBLIC_MARKETING_TENANT_ID`, `NEXT_PUBLIC_SENTRY_DSN`), infra (TLS / DB at-rest / regional hosting), backups-actually-run, RLS runtime role, legal sufficiency, provider-side no-training, and competitor facts are NOT verified.** **Not a legal audit.**
- **Status key:** **Verified** = shipping code found · **Partial** · **Not found** · **Not verifiable** · **Conflict**. "Not found" = not located in repo snapshot; may exist in infra/other repos/runtime.

---

## 1. Executive verdict

**The marketing is unusually honest and mostly backed.** Core CRM, automation, multi-provider AI, conversations, support, quote-to-cash, platform/governance, security, reliability, and extensibility claims **map to real, often hardened implementations**. The repo is large and defensive (rate limiting, CSRF, sanitization/SSRF, RLS + `tenant_id`, AES-256-GCM secrets, hash-chained audit, backups + restore, webhook retries/DLQ, plan gating, usage metering, known-issue tracking).

**It is NOT perfect.** The biggest issues are (1) a headline feature that isn't built, (2) packaging/pricing inconsistency, (3) security wording that's true but narrower than it reads, (4) several marketing-vs-code conflicts, (5) the repo's own large open-issue backlog, and (6) nothing automated guarding marketing truth. See §3.

---

## 2. What we promise (inventory)

### 2.1 Brand & global

`NuCRM` by `abetworks` (`by abetworks`; `© abetworks…product of abetworks`); _"Relationships, not spreadsheets."_; **"The revenue platform that replaces your whole tool stack."**; _"all-in-one revenue platform for teams that run sales, support, billing and marketing in one place — with AI, automation and enterprise governance built in from day one"_ (`site.ts:18-26`). `sales@nucrm.io`, `support@nucrm.io`, `hello@abetworks.in`. `no advertising/tracking cookies`, `no newsletter`, `no sequence`, `real person`, `no sales call`, `no call`, `no card`. `Cancel any time`. `Own your data, always`. `No lock-in`. `no syncing`, `no reconciliation`. (`site.ts`, `ui.tsx`, `contact-form.tsx`, legal.)

### 2.2 Hero / landing (`components/marketing/home/*`, `lib/marketing/home.ts`, `tour.ts`, `site.ts`, `app/(marketing)/page.tsx`)

`The customer operating system`; `One workspace. A lot less busywork.`; `One customer record, from first hello to paid invoice.`; `Next step, found.`; `Sales, support, billing and marketing come together around one customer record.`; **"Free plan, always" / "Your data stays yours" / "Ready in an afternoon"**; **replaces 12 tools** (CRM&pipeline, helpdesk, quoting&invoicing, e-signature, email sequences, WhatsApp&SMS, form builder, knowledge base, reporting&BI, project tracker, customer portal, workflow automation); `Nothing to integrate / Nothing to reconcile / Nothing to renegotiate`; one permission model; one audit trail; **`priced per user plus the modules you actually switch on`**; `One record, one truth`; `Eight products, one platform`; `One platform, twelve tools retired`; `Start free — no card`.
**Scale stats (`PLATFORM_STATS`):** **20 modules · 13 industry blueprints · 170+ purpose-built screens · 290+ API endpoints.** _(Verified counts: 20 `BUILTIN_MODULES`; 13 blueprints; 233 total `page.tsx` / 152 `app/tenant`; 524 `app/api` routes.)_
**Bento badges:** `Unlimited pipelines`, **`8 assistant skills`**, `Visual builder`, **`6 channels`**, `Quote to paid`, `SLA + CSAT`, `Scheduled reports`, `Audit-ready`.
**Trust badges (`TRUST_BADGES`):** GDPR data requests · SOC 2 controls · SSO & SAML · Two-factor auth · Field-level encryption · Full audit trail.
**Product tour** (`HOME_TOUR`, `product-tour.tsx`): AI drafts; automation; conversations; quote-to-cash; analytics; illustrative mocks. **Mocks disclaimed `not customer metrics`.**
**CtaBand:** `No card required…Cancel any time`; `Free plan forever…`.

### 2.3 Pricing (`lib/marketing/pricing.ts`, `app/(marketing)/pricing/page.tsx`, `home/pricing.tsx`)

**4 tiers matching product keys `free/starter/pro/enterprise`.** `No contact bands, no marketing-tier arithmetic`, `per user plus modules`, `no per-record/per-contact charge`, `no overage invoice`, `no negotiating`, `no discovering feature lives two tiers up`, `USD`, `billed monthly or annually`, `annual discount ask us`, `no card`, `no trial countdown on core CRM`, `no sales call`, `start on free decide later`.

| Tier                            | Price               | Included (marketing)                                                                                                                                                                                                                                                                                                                                                                                                      | Limits (marketing)                                                                                      |
| ------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Free**                        | **$0 forever**      | Contacts/companies/deals/tasks; one kanban pipeline; calendar/activities/notes; core widgets; **5 one-click automations**; CSV in/out                                                                                                                                                                                                                                                                                     | Users **up to 2**; Pipelines **1**; Records **Starter allowance**; Support **Community**                |
| **Starter**                     | **$29 / user / mo** | Everything Free; unlimited pipelines+stages; leads scoring+assignment; support desk tickets+notes; quotes/proposals print-ready; forms builder+embed; **Email sync/WhatsApp/Smart segments add-ons**; lead/ticket/invoice widgets                                                                                                                                                                                         | Users **Unlimited**; Pipelines **Unlimited**; Custom fields **Included**; Support **Email**             |
| **Pro** (featured `Most teams`) | **$79 / user / mo** | Everything Starter; **AI assistant** (drafting/scoring/summaries/churn); **visual automation + branching+delays**; email sequences + **lead warming**; **custom report builder+dashboards+scheduled**; **revenue forecasting + team perf**; **quote-to-cash** (invoices/orders/contracts/subscriptions/e-sign); **projects+milestones**; **industry blueprints + calculated fields**; **compliance suite GDPR+retention** | Users **Unlimited**; **AI credits Included allowance**; **Automations Unlimited**; Support **Priority** |
| **Enterprise**                  | **Custom annual**   | **Every module incl.**; **multiple isolated workspaces under one account**; **SSO SAML+OIDC**; **custom roles record+field perms**; **white label logo/colours/domain**; **territories+hierarchy+approvals**; **automated backups point-in-time+selective restore**; **audit exports + DLP + IP allow-list**; **dedicated onboarding + named contact + SLA**                                                              | Workspaces Multiple; Modules **All included**; Deployment **Cloud or private**; Support **SLA-backed**  |

**PLAN_MATRIX** (Free/Starter/Pro/Ent; `true/false/Add-on/Limited`): Core CRM; pipelines 1→unlimited; kanban+table; leads scoring+routing; custom fields; saved views; import/export+trash. **AI:** email drafting; lead scoring+deal prediction; summarisation+sentiment; at-risk+churn; **BYO provider key**; AI credit budgets+usage logs. **Automation:** one-click; visual builder (Starter `Add-on`, Pro+); branching+delays; sequences (Starter `Add-on`,Pro+); **lead warming Pro+**; **webhooks+retries+DLQ Starter+**. **Conversations:** email send/template/track all; **Gmail+Outlook sync Starter/Pro `Add-on`, Ent**; **WhatsApp Starter/Pro `Add-on`, Ent**; SMS+live chat Starter+; forms Starter/Pro `Add-on`,Ent; **domain warmup Pro+**. **Revenue:** quotes (Starter `Add-on`,Pro+); public offers Starter+; invoices+orders Pro+; contracts+subs+renewals Pro+; **e-sign Pro+**; multi-currency+tax Pro+. **Support:** tickets Starter+; **SLA+breach Pro+**; **CSAT Pro+**; KB Starter+; **portal Pro+**. **Analytics:** core all; **custom+scheduled+forecasting+calculated Pro+**; **team perf+leaderboards Starter+**. **Platform/security:** 2FA all; RBAC all; **custom roles Pro+**; **SSO SAML+OIDC Ent**; **multiple workspaces Ent**; **white label+custom domain Pro Limited / Ent**; audit+history Starter+; **backup+restore Pro+**; **GDPR+retention Pro+**; **IP allow-list+DLP Ent**; **full REST+webhooks Free `Limited` + rest**.

**PRICING_FAQ (verbatim intent):** `No. NuCRM ships as 20 modules…Core CRM, default dashboard, starter automations on every plan including Free…per-workspace add-on…Enterprise includes every module.` · `What happens when free trial ends? Nothing is deleted. The workspace drops back to the Free plan and modules above that tier become read-only until you choose a plan. Data stays.` · `Can I move from another CRM without losing history? CSV/API; map fields; keep timestamps+ownership; custom fields during import; nothing flattened.` · `No per-record or per-contact charge. Per user. Generous record/storage/API allowance. Usage visible. No surprise overage invoice.` · `AI billing: every plan from Pro up includes AI credit allowance, metered per workspace, visible by user+feature. BYO key → platform allowance bypassed entirely.` · `SSO: SAML+OIDC+session revocation+login policies+IP allow-listing = Enterprise. 2FA every plan.` · `Can one account run several brands/clients? Yes. Enterprise multiple isolated workspaces under one account, each own data separation, users, branding, custom domain.` · `Support: Free community; Starter email; Pro priority; Enterprise named contact+onboarding+contractual SLA.`
**Trial length not stated** in marketing (14d in code; legal states 14d annual + no-charge-if-cancelled + no-uptime non-Ent + Ent SLA; see §7-C).

### 2.4 Modules — `MODULES` (20), `lib/marketing/modules.ts`

_"Names…from module manifests…(lib/modules/registry.ts)."_ `/modules`: `20 modules. Switch on what you need.`, `{4} included on your plan`, `{14} available as add-ons`, `+$N/mo`, `Available from {plan}`, `Bundled with {plans}`, `All of them on Enterprise…present and future`, `add one…remove…`, `+{N} more`, `from $10`, `$10–$35`. **Build your own module** (own screens/data/permissions; events+webhooks; ship to one or offer to others; module SDK).

1. **Core CRM** $0/free/all; **Dashboard Core** $0; **Basic Automation** $0 _(5 one-click: welcome email, task reminders, deal stage alerts, lead assignment, trial expiry)_; **Automation Pro** **$29**/starter/ent-only _(visual, unlimited, conditions, multi-step, delay, branching)_; **AI Assistant** **$25**/pro/ent-only _(email drafting, lead scoring 0–100, deal win prediction, contact enrichment, smart follow-ups, BYO key)_; **Lead Warming** **$35**/pro/ent-only _(festival 20+ events, birthday/anniversary, AI-personalized, email+WhatsApp+SMS, reply intent interested/not/ask-later, auto follow-up tasks, cooldown, analytics)_; **WhatsApp Automation** **$19**/starter/ent-only; **Email Sync** **$15**/starter/ent-only _(Gmail+Outlook two-way, auto-log, open+click)_; **Smart Segments** **$19**/starter/ent-only; **Forms Builder** **$10**/starter/ent-only; **Quotes & Proposals** **$15**/starter/ent-only; **Helpdesk** **$19**/starter/ent-only; **Project Management** $0/pro/pro+ent; **Analytics Pro** **$15**/pro/ent-only _(builder, funnel, CSV, scheduled email, forecasting)_; **Calculated Fields** **$15**/pro/ent-only; **Industry Blueprints** **$20**/pro/ent-only _(13)_; **Compliance Suite** **$29**/pro/ent-only _(GDPR export, right-to-deletion, **SOC 2 reporting**, retention, audit)_; **Dashboard Leads** $0/starter+; **Dashboard Tickets** $0/starter+; **Dashboard Invoices** $0/starter+.
   (Registry actual ids/names + `pricing` + `pages`/`webhooks`/`settings_schema` in `lib/modules/registry.ts`; `service-helpdesk` named **"Helpdesk (Beta)"**.)

### 2.5 Features — `/features`, 8 pillars, `FEATURE_CATALOG` (**86 named**, `MODULES.length`=20)

_"No asterisks, no 'available on request'. If it is on this list, it ships in the product today."_

- **Core CRM:** contacts (lifecycle, scoring, merge, dup warnings, timeline, tags, bulk, CSV); companies; deals (kanban, stage automation, weighted forecast, multi-currency); leads (source, BANT, conversion, assignment, auto-distribution); tasks (kanban, reminders, bulk); calendar+meetings (sync, video links); notes; follow-ups (missed); segments; advanced search + **data explorer**; saved views; **inline editing**; **command palette**; **keyboard shortcuts**; **dark mode**; **ten-second undo**; **trash**; **bulk ops**.
- **Sales/billing/docs:** quotes (approval, public offer accept/decline no login, view tracking, print-ready PDF); offers; invoices (tax, payment, print); orders; contracts (renewal, reminders, approvals); subscriptions (recurring, trial, up/down); products+price books; **multi-jurisdiction tax+exemptions**; **multi-currency live FX**; **e-signature** (signing requests, event log, executed filed); documents; **quote→invoice**.
- **AI:** drafting (tone/lang, reviewed before send); content generation; **lead scoring 0–100 + rules + scheduled**; sentiment; summarisation; **at-risk/churn**; activity insights; **credits+governance** (per-workspace budgets, usage logs, admin prompt templates, **BYO key**); **nothing auto-sends unless enabled**; **audit**.
- **Automation:** visual builder; **event triggers**; sequences; assignment rules; **lead warming**; **approvals**; **webhooks in/out + retries + logs + DLQ replay**; **scheduled jobs**; **full execution logs**.
- **Conversations:** email; **WhatsApp**; SMS; live chat; calls; forms; **visitor tracking**; notifications.
- **Support:** tickets; **SLA**; **CSAT**; **KB**; canned; **portal**.
- **Analytics:** report builder; dashboards; **scheduled CSV**; forecasting; team perf; email analytics; calculated.
- **Platform:** **multi-workspace isolation at data layer**; RBAC + custom roles; custom fields/picklists; 13 blueprints; **immutable audit + field diffs**; **backups point-in-time + selective + trash + undo**; **usage metering** (records/storage/API/AI); **white label + custom domain incl. portal**; localisation; export.
- **Security:** hardened cookies + **2FA** + login policies; **SAML + OIDC + automatic provisioning (+SCIM)**; **IP allow-list**; **brute-force**; **session revocation**; **field-level encryption**; **encryption at rest + in transit**; **input sanitisation**; **DLP**; **GDPR + retention + SOC 2 controls**; **monitoring + rate limiting**; **anti-forgery**.
- **Extensibility:** **integration engine** any API + base URL + key + template builder; **connect-any-API from workflow**; built-in connectors; **REST API**; **webhooks**; **OAuth 2.0 authorization-code**; **scoped revocable API keys**; **module SDK**; **plugins**; **embeddable widgets**.
- **Experience:** command palette; keyboard; inline; **ten-second undo**; dark mode; **installable + offline + bottom sheets + swipe + pull-to-refresh**; a11y (keyboard, screen-reader, reduced-motion, high-contrast); **multi-language per-user switch**.

### 2.6 Pillars (`lib/marketing/features/pillars/*`, `/features/[slug]`, `/features/revenue`→slug `quote-to-cash`)

**sales-pipeline**; **ai**; **automation**; **conversations**; **quote-to-cash**; **support**; **analytics**; **platform**. Per-pillar `headline/sub/blurb/highlights/capabilities/outcomes`, `Everything in {name}`, `Packaging` `+$N/mo`, `Try…`, `this list is literal`. _(One drift: `tour.ts` links `/features/revenue`; actual slug `quote-to-cash`.)_

### 2.7 Integrations (`lib/marketing/integrations.ts`, `app/(marketing)/integrations`, `home/integrations`, `site.ts`)

_"Built in" = first-party connector ships._ `Does it integrate…yes`, `no marketplace hunt`, `no middleware subscription`, `no per-task pricing`, `Connect almost any API…base URL + key…works out request patterns`, `No connector no problem`, `every delivery attempt logged`, `exponential backoff`, `dead-letter replay`, `Everything in interface over documented API`, `API keys scoped + revocation`, `tiered rate limits + headers + metering`, `signature verification`, `inbound`, `bulk + full export`, `module SDK`, `embeddable widgets`, `no silently loses events`. **22 connectors:** SendGrid, Mailgun, Resend, **Gmail, Outlook**, WhatsApp Business, SMS gateways, Telegram, Slack, Stripe, OpenAI, Anthropic Claude, Google Calendar, SAML providers, OpenID Connect, Webhooks, Inbound webhooks, REST API, OAuth 2.0 apps, Embeddable forms, Website chat widget, Visitor tracking. `Zapier 6,000+ apps` (app-level UI). **`POST /api/v2/deals 201` illustrative.**

### 2.8 Industry blueprints (13) + solutions (`lib/marketing/solutions.ts`, `/solutions`, `modules`, `abetworks`)

_"13 blueprints covering 21 real pipelines; one click installs real pipelines, custom fields, automations; not a demo; nothing fenced off; full CRM underneath; configured before you log in; your industry not listed→unlimited pipelines+custom fields+formulas+approvals+territories…; working pipeline before end of afternoon; migrate in an afternoon; no cut-over."_ Industries: Real estate · SaaS&software · Consulting&agencies · Recruitment&HR · Insurance · Healthcare&clinics · Education&training · E-commerce&retail · Legal&law · Fitness&wellness · Travel&tourism · Automotive&dealerships · Financial services. _(13 ✓; `lib/modules/industry-templates.ts`; seeded `0128`.)_ `problems`/`fair` context per industry. _(Marketing `modules.ts` says "13 industries" listing 13; `registry` lists 13.)_

### 2.9 abetworks studio + 8 packaged products (`lib/marketing/abetworks.ts`, `/abetworks`)

Studio `Software that respects the people using it.`; `abetworks is a small product studio…`; `NuCRM is our platform`, `eight focused products on it`, `full CRM underneath`, `nothing needs integrating`, `no syncing`, `no migration`, `one record/model/trail`, `Free to start. Nothing to migrate later`. **Six commitments:** adoption; one record one truth; **own your data always**; **priced predictable** (no contact bands, no surprise overage, no negotiating); **governance not an upsell**; ship-listen-ship. **Working with us:** real person; answers; usually one working day; `if wrong fit tell you before you sign…rather lose sale than churn in six months`; `not a script/routing desk`.
8 products: **AI Sales CRM**, **Proposal Generator**, **WhatsApp Automation**, **Helpdesk**, **Recruitment ATS**, **Real Estate CRM**, **E-Commerce CRM**, **Invoice & Billing**; each `hook`, real `dashboard` metrics names, `workspace`, `quickActions`, `pipeline`, `whoFor`, `modules`, `solution`, `Start free`. `Full export…no lock-in…not sold…no advertising/tracking…no newsletter.`

### 2.10 Comparisons (`/compare`, `lib/marketing/compare.ts`)

**Competitors:** HubSpot, Salesforce, Pipedrive, Zoho CRM, monday CRM. `COMPARE_OVERVIEW` matrix + per-competitor `hook/fairPoints/friction/answers/matrix/bestFor/switching`, `not a hit piece`, `where competitor wins`, `genuinely good`, `we only claim what ships`, `capability+packaging not budgets`, `we review quarterly`, **`based on publicly documented packaging at time of writing…confirm against current quote`**. **Migration:** afternoon; CSV/API; map+create custom; blueprint; rebuild automations; **run in parallel/no exclusive cut-over**; `no data loss`; `no downtime`; `ask us to help`; `no sales call`; `no call`; `free workspace`; `no retention maze`. `NuCRM vs X` recurring NuCRM claims + `Where X wins` + `bestFor`.

### 2.11 Security / compliance / reliability (`app/(marketing)/security`, `lib/marketing/security.ts`, `site`, `home`, `pricing`, `compare`, legal `dpa`)

- `Not a badge wall…where something is a commitment rather than shipped control say plainly`, `Permissions and audit are screens…during trial`, `no NOT-VERIFIED markers`, `SOC 2 aligned…no attestation…ask us for current status`.
  **Security pillars:** **Isolation you can point at** (data-layer separation; forget-filter→nothing; per-workspace users/roles/branding/domain; **impersonation explicit time-bound logged**; usage metered); **Access controlled properly** (past admin-or-not; unlimited custom roles; **record+field**; **SAML+OIDC**; **2FA+login policies**; **IP allow-list+brute-force**; **session listing+revocation**); **Data protection** (`sensitive values encrypted at field level on top of encryption at rest; every input sanitised before stored/rendered`; **field-level encryption for sensitive attributes**; **encryption at rest + in transit**; **DLP+monitoring**; **input sanitisation injection+script**; **anti-forgery every state-changing**; **tiered rate limiting API**); **Provable history** (`who changed deal value in March…seconds…before`; **immutable audit log**; **field-level before/after**; **security event tracking+alerting**; **error+access monitoring retention**; **exportable audit evidence**).
  **Compliance:** **GDPR** (SAR, erasure w/ dependency, portability, retention schedule; processing records + audit; not support tickets); **SOC 2 aligned controls** (not certified; `ask current attestation`; RBAC, audit, change history, monitoring, tested backup/restore; `SOC 2 reporting` module); **Data residency & deployment** (cloud default; **private deployment**; **region on Enterprise**; **sub-processor list on request**; **DPA available**; regional hosting Enterprise; `cloud or private`; `self-host`). **No HIPAA/ISO/PCI/CCPA/FedRAMP.** **No numeric uptime/24-7; contractual SLA Ent**; legal non-Ent no-uptime + Ent SLA + `30-day` incident + `14-day` annual refund + `no charge if cancelled before trial ends` + cancellation-at-period-end + retention window + no-deletion-during-suspension + reactivate + `no retention maze`.
  **Reliability:** scheduled backups + **point-in-time + selective restore** + `restore tested`; **nothing deleted immediately** + soft + trash + restore + **ten-second undo**; **integrations fail safely** retry backoff + **DLQ inspect+replay** + `partner outage never silently loses events`; **watched continuously** health + error + perf + rate-limit + alerting; **works when network doesn't** `instal­lable…offline-capable reading…graceful reconnection…queued actions`; **service commitments** contractual SLA + named contact + incident comms.
  **SECURITY_FAQ:** `Only users you invite. Support staff cannot browse; explicit time-bound impersonation written to audit + visible to admins.` · `Get data out any time without asking…CSV + full structured + API.` · `On cancel…export during retention window then deleted per agreement.` · **`Do you train AI models? No…only context needed…BYO key…usage logged.`** · `Private deployment under Enterprise.` · `Vulnerability report…acknowledge quickly…triage+remediation…credit.`.
  **Trust self-claims:** `Governance is not an upsell`, `enterprise depth in a five-person-team product`, `You keep your data`, `nothing gets synced`.

### 2.12 Contact & legal

`Contact page` real person; one working day; no nurture; no phone; `POST /api/leads/public` into own workspace; **fallback email if `NEXT_PUBLIC_MARKETING_TENANT_ID` unset**; `We use what you send…nothing else`; no newsletter. Legal `dpa`,`terms`,`privacy`,`cookies`,`refunds` (see §7-C). `No advertising or tracking cookies`, `essential + optional prefs`, `no tracking to opt into`, `no marketing`. `Powered by abetworks`. `Proprietary & confidential`, `© 2026 abetworks`, `NuCRM Enterprise`. `robots index/follow`, `sitemap`, `keywords`.

---

## 3. What's actually built (promise → evidence) + VERDICT

### 3.1 Core CRM — **Verified**

`app/tenant/{contacts,companies,deals,tasks,leads,pipelines,calendar,meetings,activities,segments,search,follow-ups,trash,reports,orders,quotes,...}`, `app/api/tenant/*`, `drizzle/schema/*`, `lib/{contacts,deals,leads,lead-scoring,assignment,assignment-resolver,formula,history,...}`, `app/tenant/settings/{custom-fields,picklists,tags-manager,hierarchy,territories,assignment-rules,lead-scoring,...}`, `app/api/tenant/assignment-rules`. Contacts lifecycle/tags/timeline/merge/dedup; companies hierarchy; kanban; custom stages; assignment round-robin/load/rule; BANT; unlimited pipelines; custom fields/picklists; calculated; CSV in/out; `app/api/tenant/trash` + soft `deletedAt` + **`lib/use-delete-with-undo` "10s undo via trash PATCH"** + `lib/undo`. _(Known open bugs §5.)_

### 3.2 Automation — **Verified (+packaging caveats)**

`app/tenant/workflows`, `app/tenant/sequences`, `app/tenant/approvals`, `lib/automation/*`, `app/api/tenant/{automations,workflows,sequences,approvals,webhooks}`, `app/api/webhooks/*`, `app/api/cron/*`, `worker.ts`, `lib/cron`, `lib/webhooks/*`. 5 one-click (`automation-basic` features); visual builder; conditions; **branching**; **delays**; multi-step; event triggers (+more); drip + auto-exit-on-reply + enrolment; round-robin/load; approvals; **webhooks in+out + HMAC + exponential backoff (5m→30m→2h→12h→24h) + DLQ + replay + logs + field mapping + idempotency + SSRF-safe**; scheduled jobs; full logs. `automation-pro`. _(Packaging §4; `automation-pro.pages` drift; registry vs marketing `includedIn`.)_

### 3.3 AI — **Verified (multi-provider, deterministic-first; packaging + no-training caveats)**

`lib/ai/*`, `app/api/tenant/ai`, `app/api/ai`, `app/tenant/ai/*`, `app/tenant/settings/{ai-providers,ai-templates,ai-activity,usage}`, `app/superadmin/token-control`, `app/api/cron/ai-auto-followup`, `lib/ai/gateway`, `lib/ai/plan-gate`, `lib/ai/credits*`, `lib/ai/secrets`, `app/api/tenant/ai-providers`, `app/api/tenant/ai/*`. **Providers OpenAI · Anthropic · Groq · Ollama**; BYO encrypted key; fallback chain; `ai_activity`. **8 skills** verified names. **Plan gate `ai_assistant`/`ai_*`.** **Credits:** `tenantAiCredits`,`aiCreditsLedger`,reserve/release; **token budgets** `tokenBudgets/tenantTokenLimits/userTokenLimits`, `checkTokenAndLimits`+`recordUsage`, `usageAlerts`,`costAnomalies`,`aiUsageLogs`, **`app/superadmin/token-control`**, **admin prompt templates**; BYO→not centralized. **nothing auto-sends unless enabled**; `ai-auto-followup` opt-in; audit. **Repo policy deterministic-first; AI not load-bearing; deterministic fallback; works with AI disabled.** `ai-assistant` registry says "Claude" but gateway multi-provider. **`no training on customer data` not independently verifiable provider-side.** _(Packaging §4.)_

### 3.4 Conversations — **Verified except `email-sync`**

- **Email** `app/tenant/emails`, `app/tenant/email-templates`, `app/api/tenant/email*`, `app/api/tenant/email-warmup`, `lib/email/*` (`service`,`router`,`tracking`,`bounce-handler`,`unsubscribe-token`,`spam-check`,`warmup`,`send-optimizer`,`escape-html`), `app/tenant/settings/email{,/warmup}`, `app/api/webhooks/resend`, `app/api/track/{open,click}`, open+click, unsubscribe, bounce, `app/api/tenant/email/{bulk,analytics,templates,test-send,tracking}`. **Providers Resend · Brevo · SendGrid** core; **Mailgun** integration. **`email-sync` NOT built (§4-A1).**
- **WhatsApp** `app/api/webhooks/whatsapp`, `app/api/tenant/whatsapp/{messages,send,templates}`, `lib/whatsapp`, `components/tenant/whatsapp-chat`, `whatsapp-panel`, `whatsapp-bot`.
- **SMS** `app/tenant/sms`, `app/api/tenant/sms{,/templates,/webhook}`. **Live chat** `app/tenant/chat`, `app/api/tenant/chat{,/widget,/[sessionId]}`, `lib/chat`, `app/lead-capture`, **`service-helpdesk`-gated**, transcripts. **Calls** `app/tenant/calls`, `lib/dialler`. **Telegram** `app/api/webhooks/telegram`. **Slack** `lib/integrations/providers/slack`, `app/api/...slack`. **Forms** `app/tenant/forms`, `app/api/tenant/forms`, `app/forms/public`, `app/tenant/forms/public`, `app/lead-capture`, spam/conditional/multi-step/embed. **Visitor tracking** `public/visitor-tracker.js`, `app/tenant/visitors`, `app/api/tenant/visitors/track`. **Notifications** in-app+email+channels. `app/tenant/settings/integrations` UI **Webhook/Slack/Zapier/Resend/Telegram/WhatsApp**. **`Zapier 6,000+`** = Zapier platform. _(Packaging §4; no-first-party-count.)_

### 3.5 Support — **Verified**

`app/tenant/tickets` (kanban/table/status/notes/assign), `app/api/tenant/tickets`, `app/api/tenant/canned-responses`, `app/tenant/settings/{sla,csat}`, `app/public/csat`, `app/tenant/kb`, `app/api/tenant/kb`, `app/portal/(protected)/kb`, `app/tenant/settings/portal`, `app/api/portal/*`, `service-helpdesk`, **branded customer portal** tickets+invoices+quotes+KB+account, SLA `app/api/...sla`, CSAT, canned.

### 3.6 Quote-to-cash — **Verified (repo task list stale)**

`app/tenant/{quotes,invoices→app/api/tenant/invoices,orders,contracts,subscriptions,products,...}`: `app/api/tenant/quotes/[id]/{pdf,convert-to-invoice}`, `app/api/tenant/invoices/[id]/{pdf,send,payments}`, `app/p/offers`, `app/p/sign`, `app/tenant/esignature`, `app/api/tenant/esignature{,/webhook,/assignment-rules}`, `lib/esignature` **(DocuSign·HelloSign·internal)**, `app/api/cron/{contract-renewal-check,subscription-renewal-check}`, `app/tenant/settings/{tax,currency}`, `lib/currency`, `app/api/webhooks/{stripe,razorpay,payu}`, `lib/billing`, `app/api/tenant/invoices/[id]/payments`, products/price books, `app/tenant/orders`. Print-ready PDF (`lib/pdf`) + browser print.
**Repo `AGENTS.md` lists #431/#440/#433 OPEN but code ships `convert-to-invoice`,`invoices/[id]/pdf`,`invoices/[id]/send`,`contract-renewal-check` → `AGENTS.md` stale.** _(Known open #440/#431/#433 vs code.)_

### 3.7 Platform & governance — **Verified w/ nuances**

- **Tenant isolation:** 259 `CREATE POLICY`, `lib/db/rls*`, `app.is_super_admin`, `app.current_tenant`, pinned ctx, `tenant_id`, RLS-forced (mig `0100`,`0115`,`0141`), repo rule. **Own audit caveats §5.**
- **Auth/session:** session hardened cookies; **2FA/TOTP** `lib/auth/totp`,`totp-lockout`,`app/api/auth/2fa`,every plan; **CSRF** `lib/auth/csrf`,`csrf-token`,safe-methods; **login policies**; `app/tenant/settings/sessions`,`app/api/tenant/settings/sessions`; **brute-force** `lib/security/brute-force`; **IP allow-list** `lib/ip-whitelist`; **SSO SAML + OIDC** `lib/auth/sso*`,`app/api/auth/sso`,`app/tenant/settings/sso`; **SCIM** `app/api/scim/v2`,`/Users`; **OAuth 2.0 authorization-code** `app/api/auth/oauth/{authorize,token,revoke}`,`app/tenant/settings/oauth-clients`; scoped revocable **API keys** `app/tenant/settings/api-keys`,`lib/usage/api-key-quota`; `app/api/scim`.
- **RBAC:** `app/tenant/settings/{roles,rbac}`,`lib/rbac`,`app/api/tenant/rbac/*`, **record+field** `fieldPermissions`,`record_permissions`,`lib/rbac/field-permissions`, `field_permissions`,`record_permissions` tables, **team hierarchy**, **territories**, built-in roles + **unlimited custom**, approval rules.
- **Audit/history:** `append-only audit_logs`,`lib/audit`,`computeHash` canonical, **hash-chain `previousHash/currentHash`,`lib/data-integrity-audit-chain`,`gapDetected`,`tamperingSuspected`**, no update/delete API, `logAudit`,`logSuperAdminAction`,`app/api/tenant/audit`,`app/superadmin/audit`,`app/api/superadmin/audit-exports`,`app.tenant.settings.audit`, `app/superadmin/audit`, `lib/history` field before/after, `app/api/...change-history`. _(Caveats §4-A18/§5.)_
- **DLP** `lib/dlp`, PII masking, export logging. **Security event tracking + alerting**. **Monitoring** `lib/monitoring`,Sentry(`scrubPii`,`DATA_COLLECTION` ceiling),`app/superadmin/{monitoring,health,errors}`,`app/api/cron`. **Rate limiting** `lib/rate-limit`,`lib/api/*`,`plans.rateLimitConfig`,`maxApiCallsDay`,`lib/usage`,`app/api/tenant/usage-status`,`app/superadmin/rate-limits`. **Tiered.**
- **Backups/recovery:** `lib/backups/*`(`backup-service`,`encrypt`,`offsite`,`integrity`,`retention-policy`,`backup-error`,`script-backup-record`,`runtime-fs`,`paths`),`app/api/cron/{auto-backup,backup-verify,backup-health}`,`app/api/superadmin/backups`,`app.superadmin.backups`,`app/api/tenant/settings/backup`,`app.tenant.settings.backup`,`app/api/tenant/backup`,`app/superadmin/selective-restore`,`app.api.superadmin.selective-restore`,`lib/restore`,`app/api/superadmin/...restore`,`app/api/superadmin/tenants`, recoverable trash, **point-in-time + selective**, `app/superadmin/selective-restore`, backup verify. _(#663 caveat; prod not verified.)_
- **GDPR/compliance:** `lib/compliance/{gdpr,soc2,request-lifecycle,stale-requests}`,`app/api/tenant/compliance/{gdpr,retention,soc2}`,`app.api.cron.cleanup`,`app.tenant.settings.compliance`,`app.api.tenant.compliance`, **DSAR + erasure + portability + retention auto-cleanup**, `app/api/cron/cleanup`, `lib/compliance/gdpr`, **DPA `app/(marketing)/legal/dpa`**, `sub-processor`, `app/(marketing)/legal/*`, `app.api.tenant.compliance.soc2`, **`lib/compliance/soc2.ts` self-generated report (`compliant|partial|non_compliant`, not attestation)**. _(SOC2 §4-A6.)_
- **Impersonation:** `app/api/superadmin/impersonate`,`impersonationSessions`, explicit, one-at-a-time, **24h `expiresAt`**, `logSuperAdminAction`, restore membership, **confirmation dialog #546**, admin-visible.
- **White label + custom domain:** `lib/branding`,`app.tenant.settings`,`tenants.customDomain`,`subdomain`, live unique, `proxy.ts`, portal. `app.tenant.settings.admin`. **Workspaces** `app/api/tenant/workspace`,`tenant_members`,`POST` create. **Module gating** `lib/modules/*`,`app/api/tenant/modules`,`app.tenant.modules`,`app.superadmin.modules`,`app.api.superadmin.plans`, `checkPlanGate`,`requireModule`,`forceEnabled`,`lib/modules/sdk`,`app.tenant.plugins`,`lib/plugins`.
- **Offline PWA:** `public/manifest.json`,`public/sw.js`,`app.offline`,`service-worker-registration`,`lib/keepalive`,`bottom-sheet`,`swipeable`,`pull-to-refresh`. _(Offline mutation queue NOT; native NOT.)_
- **Self-host/private:** `Dockerfile`,`deploy/`,`docker-compose*`,`pm2`,`docs/DEPLOYMENT`,`npm run db:*`, `app/tenant/settings/sso`,**private deployment Ent**, `lib/feature-flags`, `npm run seed`. **Regional/residency Not verifiable.**

### 3.8 Experience — **Verified partial**

Command palette, keyboard, inline-edit, dark mode, `app/not-found`,`app/error`,`app/global-error`,`app/loading`,`app/(marketing)/error`,`loading`, per-section `error/loading`, `lib/a11y`, `app/globals.css`, **PWA**, **i18n `lib/i18n` + `app/(marketing)`**… _(a11y + i18n + pages caveats §4-A4/§4-A5.)_

---

## 4. Gaps & mismatches (ranked; verified)

### A1. `email-sync` (Gmail + Outlook **two-way sync**) — **Not found** _(BIGGEST)_

Promised: `integrations.ts` Gmail/Outlook "two-way mailbox sync…automatic logging" `builtIn`; PLAN_MATRIX "Gmail and Outlook two-way sync" Starter/Pro `Add-on`,Ent; `modules.ts` `email-sync` **$15** "Gmail connection, Outlook connection, Two-way sync, Auto-log to contacts, Open tracking, Click tracking"; catalog; `/features/[slug]` conversations→`email-sync`; **`lib/modules/registry.ts` `email-sync` "Gmail & Outlook 2-way sync…Auto-log…Open tracking…Click tracking", `provider gmail|outlook`, starter15/pro15/ent0**; `docs/planning/MODULE_ACTIVATION_PLAN`; `docs/adr/0006`; `MODULE_ACTIVATION`.
**Reality:** outbound providers + **calendar** OAuth + generic inbound webhook + Resend inbound + email open/click tracking; **ADR-0006 Status: Proposed**; **no Gmail/Outlook mailbox OAuth (`gmail.googleapis`, MS Graph mailbox), no IMAP, no sync worker, no `app/api/tenant/email-sync`, no `app/tenant` Gmail/Outlook, no `app/api/auth` Gmail/Outlook; `app.tenant.settings.integrations` lacks Gmail/Outlook.** `email-sync` `pages` absent; registry install possible if `enabled`; billing `price15`. **Fix or reword + unprice + un-`enabled`.**

### A2. Pricing / packaging **conflicts**

`/pricing` `PLAN_MATRIX` vs `/modules` `MODULES.includedIn/addOn` vs `lib/modules/registry.ts` `pricing` vs `scripts/seed-dev.ts` `PLAN_ROWS` vs legal vs Stripe disagree.

- **Starter `Unlimited users`** vs seed `maxUsers:5`. **Pro `Unlimited`** vs seed `25`. **Free `Up to 2`** ✓ (seed 2).
- **Pro name `Pro`** vs DB name **`Professional`** (id `pro`). **Enterprise `Custom annual`** vs seed `priceMonthly 199/priceYearly1990`. **Starter `$29`** ✓; **Pro `$79`** ✓; **Free `$0`** ✓. Annual discount vs `priceYearly`.
- **Pro `includes`** `AI/automation/analytics/...` vs **`Add-on`** + registry `price` + `modules.ts` `includedIn:['enterprise']`. **automation-pro** `/pricing` Pro incl. vs `modules` Ent-only+$29 vs registry starter+pro `enabled price29`. **ai-assistant** Pro+credits vs `modules` Ent+$25 vs registry pro `price25`. **lead-warming** Pro vs `modules` Ent+$35 vs registry pro `price35`. **analytics-pro/calculated-fields/industry-templates/compliance** Pro vs Ent+$N vs pro `priceN`. **service-helpdesk/sales-quotes/marketing-segments/email-sync/forms-builder** Starter vs `modules` Ent+$N vs starter `priceN`. **`service-helpdesk` "Helpdesk (Beta)"**. **`automation-pro` vs Starter `Add-on`.** **`Custom roles`** `from Pro` (compare) vs Pro+ vs Ent. **White label** `true` vs `Limited` Pro/Ent. **Webhooks `Free Limited`.** **`SOC 2 reporting`** module vs `aligned/no attestation`. **`SOC 2 reporting`** vs marketing. **`unlimited`** vs numeric. **`no contact bands`** vs `maxContacts`. **`Project Management` $0 pro vs `Everything in Pro`.**
- **Enterprise `every module incl.`** vs registry enterprise `enabled price0` vs seed `features`. **`Multiple workspaces under one account`** §4-A15.
- **Add-on `price`:** `modules` `+$N/mo` + `pricing` "per-workspace add-on" vs **`checkPlanGate` checks `enabled` NOT `price`** + **`POST /api/tenant/modules` installs without charging** + **separate optional `POST /api/tenant/billing/modules` Stripe `priceInCents=price*100` `module_addon`** + super-admin **DB `manifest.pricing` overrides** + `STRIPE_PRICE_*`. **`price` not necessarily billed.**
- **`lib/marketing/modules.ts` says "mirror registry/change here too" but diverges.** `pricing.ts` says prices "commercial…live only in this file" but **DB/Stripe win at runtime.** `docs/planning/MODULE_ACTIVATION_PLAN` disagrees. **Production `plans` not inspectable.**
- **"20 modules"** ✓ registry; `modules`=20; `pricing FAQ`=20; `/modules`=`MODULES.length`. **`PLATFORM_STATS` 170+/290+** ✓. **`13+21`** ✓. **`8/6/8/12/86/22/4/5`** ✓. **`$10–$35`** ✓. **"4 free+14 paid"** registry vs `modules`.
- See **§7-C legal** + **§5 repo docs**.

### A3. Plan limits **not hard-enforced by default** + "no contact bands/no per-record/unlimited" conflicts

`USAGE_LIMITS=on` required for **402**; default **off** (`lib/usage/middleware.ts`, `limitsEnforce`, `app/api/tenant/invite/send`, `app.api.tenant.contacts`, `app.api.tenant.deals`, `app.api.tenant.documents`, `app.api.leads`, `app/api/tenant/leads`). Off→record+alert+proceed. `limit==null` unlimited. Super-admin bypass. **Always-on exceptions:** storage, task `maxTasks`, trash-restore, `maxDeals`/contacts _under_ `limitsEnforce`, API rate, `maxApiCallsDay`. **`plans` numeric caps + UI.** **`maxAutomations/maxForms`** display; not all hard. **No overage invoice** (no metered overage) + **no per-record pricing** true; **but `maxContacts/maxDeals/maxUsers` bands + `maxStorageGb` + `maxApiCallsDay` + `maxAutomations` + `maxForms`** → **"no contact bands" overshoot**; `unlimited` not unless plan row `-1/null`. **Seeded `plans` numbers.**

### A4. Trial-end wording vs actual — **Conflict** _(recap precise)_

Marketing PRICING_FAQ `nothing deleted; drops back to Free; modules read-only; data stays` (`pricing.ts:234-237`). **Reality:** 14d `DEFAULT_TRIAL_DAYS`; `app/api/cron/trial-check` sets **`status='trial_expired'`** (no `planId='free'`, no read-only); `lib/tenant/context.ts` **redirect `/tenant/*`→`/tenant/trial-expired`** (settings+trial-expired exempt; **`/api/` exempt**); `app.tenant.trial-expired` `Upgrade to a paid plan…keep all your data` + **`Continue to Dashboard`**; **not read-only**; data preserved. `app.superadmin` statuses; **`.agents FEAT-001` crons process `trial_expired`**. **Legal `refunds`** differs (14/30, no-charge, retention, etc.) not reconciled.

### A5. Security wording is true but **narrower than it reads**

- **Field-level encryption** = **AES-256-GCM** `lib/crypto` on **sensitive secrets** (passwords/hashes, TOTP, API key/secret, OAuth/access/refresh, private key, client secret); `SENSITIVE_FIELDS`; `encryptSensitiveFields`; `encryptedKey`/`encrypted_api_key`; `ai_provider_secrets`; `lib/backups/encrypt`; `ENCRYPTION_KEY`. **Custom CRM fields JSONB; no per-field CRM PII encryption; no app-level at-rest; `encryptSensitiveFields` internal-only.** "sensitive attributes" defensible; **not general field-level CRM encryption.**
- **Encryption at rest + in transit** at-rest=DB/volumes + `nginx.conf` + infra; **not verifiable in app**; legal `dpa/privacy` assert. `TLS`.
- **Immutable audit log** = append-only + no app delete + **hash-chain tamper-evidence**; **but known #684/#661/#682; admin/system; enforcement gaps.**
- **Tenant isolation** = RLS + `tenant_id` + context; **own audit `RLS may be inert in production…indeterminate` + no central middleware + #664 + #683 + #666 + #3280 + `.agents FEAT-001`.** "forget filter→nothing" design intent; **not guaranteed in snapshot.**
- **Anti-forgery every state-changing** `lib/auth/csrf`; **but no central middleware; per-route self-enforce; #657.**
- **Tiered rate limiting API surface**; **but #652 PATCH/DELETE/GET; #653.**
- **Sanitisation injection+script** DOMPurify `lib/sanitize-dompurify`,`safeFetch` SSRF; **but #657 sanitisation + partial Zod + #683 + no SQLi + no full proof.**
- **SOC 2** §4-A6. **GDPR** verified product features + DPA; **not article-level legal review.** **`no training on customer data`** no training in code; **can't verify provider-side.** **Regional/residency/private Not verifiable.** **Support-staff** verified code; runtime not. **`no numeric SLA/uptime`** + contractual.

### A6. SOC 2 — not attested; self-reported

`SOC 2 aligned controls…not certified…ask current attestation`; `TRUST_BADGES SOC 2 controls`; **`compliance` module "SOC 2 reporting"**; `lib/compliance/soc2.ts` **generated report `compliant|partial|non_compliant`** not external attestation. `/modules` slight over-promise. **No ISO/HIPAA/PCI/CCPA/FedRAMP; no attestation artifact in repo.**

### A7. Cookie/tracking claim vs reality

`no advertising/tracking cookies`, `no tracking to opt into`, `essential + optional prefs`, `no marketing`, `no newsletter`. But **Sentry** `instrumentation-client` `scrubPii`+`DATA_COLLECTION` GDPR ceiling; **first-party product analytics `app/api/track/event|click|open`**; **`nucrm_anon_id`**; **in-app `nucrm_vid` localStorage**; **email open/click pixel** `app/api/track/open|click`,`lib/email/tracking`; **website visitor tracking `public/visitor-tracker.js` + `app/tenant/visitors` + `app/api/tenant/visitors/track`**; `app/api/track/*`. **No advertising tracking + PII scrubbed**; **not literally "no tracking."** Self-tracking customers' _prospects_ on their sites = product feature, disclaimed. **Marketing-site no-ad claim holds**; nuance needed re product analytics + legal. **`Sentry`** not named in marketing.

### A8. `email-sync` recap — see A1.

### A9. Connector list + drift

Marketing 22 (§2.7). **App:** `resend/brevo/sendgrid`,`lib/integrations/providers/{mailgun,sendgrid,openai,slack,custom}`,Google+Outlook **calendar**,`openai/anthropic/groq/ollama`,`stripe/razorpay/payu`,`app.tenant.settings.integrations` UI set, `app.api.webhooks.*`. **Gmail/Outlook→A1. `Zapier 6,000+`. `SMS` provider unverified. `Slack/Telegram` notifications. `groq/ollama/brevo/razorpay/payu/docusign/hellosign/groq` not marketed. `OAuth 2.0 apps` `app.api.auth.oauth`.**

### A10. `automation-pro` routing + naming drift

registry `pages` `['/tenant/automation/builder','/tenant/sequences']` but shipping **`app/tenant/workflows`**; no `app/tenant/automation/builder`. `service-helpdesk` **"Helpdesk (Beta)"** vs marketing **"Helpdesk"**. `email-sync`/`whatsapp-bot` no `pages`. `ai-assistant` "Claude" vs multi-provider. **Pro vs Professional.** `tour` **`/features/revenue`**→`quote-to-cash`. `app/...automation` links break.

### A11. Scheduled reports output + links

**`CSV`-only** catalog `:116` vs **`.csv` OR `.pdf`** `app/api/cron/scheduled-report-delivery` `renderReportPdf` + `tour.ts` "PDF or CSV" + `modules` "CSV" + registry "PDF export + scheduled email"; `PDF or CSV` vs `CSV`. `daily/weekly/monthly`,`execution history`,`scheduled…`. `/features/revenue`.

### A12. Video conferencing links not auto-generated

`meetingUrl` stored + calendar sync; **no auto Meet/Zoom/Teams.**

### A13. API breadth vs reality + known issues

`everything`,`documented`,`every entity`,`full`,`app.api-docs`,`app.docs`,`docs.api-envelope-state`,`docs.API_MIGRATION`,~524 routes,keys+OAuth+SCIM+webhooks,`api-docs`. **No parity proof; no central middleware; unbounded exports; #655 format; #652; #683; #666; #3153; trial `/api` exempt; `app/api/leads/public`; `app.api.v2` illustrative.**

### A14. Platform-limit fields exist but split enforcement

`plans.*`,`app.api.tenant.usage-status`,`app.tenant.settings.{usage,billing,admin}`,`app.superadmin.plans`,`app.api.superadmin.plans`,`forceEnabled`,`lib.usage`,**`maxAutomations used:0`.** display≠enforce; flag; prod unknown.

### A15. `Multiple workspaces under one account` — no parent account + separate billing

`tenant_members`,`POST /api/tenant/workspace` (`planId:'free'`,owner admin),per-tenant `planId`+`subscriptions`,`tenants.ownerId`,`customDomain`,`subdomain`,RLS. **No `accounts` parent, no shared enterprise billing, no auto-Ent, workspace-creation not under one subscription.** "one account" loosely backed. **Seed vs Ent.**

### A16. Offline PWA — no queued actions; not native

manifest+sw cache+`/offline`+reading+graceful+installable; **no `sync`/queue/outbox; no `backgroundSync`.** claim `queued actions`. **PWA not native app-store.**

### A17. `field-level encryption` scope + at-rest/in-transit — see A5.

### A18. `immutable audit` stronger+weaker — see A5.

### A19. tenant isolation design vs runtime — see A5.

### A20. trial — see A4 + §7-C.

### A21. support not verifiable in code + no numbers + legal — see §2.11/§7-C.

### A22. contact form `app.api.leads.public` + `NEXT_PUBLIC_MARKETING_TENANT_ID` + fallback.

### A23. cancellation/retention/export legal vs marketing conflicts — see A4/§7-C.

### A24. **deterministic-first AI** + gating + credits + no-auto-send — verified; **not contradiction.**

---

## 5. The repo's **own** open issues / admissions that contradict marketing

**Source:** `AGENTS.md` (Agent 1/2 open + pending PRs + PR policy + known counts), `EXPERT-AUDIT-REPORT.md` (2026-08-31; grades B+/B−-C+/A−/B/A−; **RLS may be inert**, **no central middleware**, **orphaned queues**, **unbounded exports**, **partial Zod**, **indeterminate isolation**), `.agents/tasks/*`. **Self-reported; not re-litigated; some now contradicted by current code (e.g. #431/#440/#433); `AGENTS.md` says open; not verified at runtime.** Full text in repo; key list:

**Security/isolation/correctness:** **#664** contacts **cross-tenant leak**; **#680** optimistic concurrency all updates; **#685** 36 multi-table txn; **#657** **CSP `unsafe-eval/inline`, X-Powered-By, sanitisation**; **#652** rate limiting PATCH/DELETE/GET; **#683** dynamic-SQL allowlist; **#661** **audit filters, session invalidation, notification delivery**; **#684** **deletedAt `super_admin_audit_logs`** + email; **#682** **migration journal dup/gaps**; **#666** API/E2E auth/**tenant-isolation tests**; **#667** **75 `expect(true).toBe(true)`** + E2E; **#663** **S3 backup env mismatch, email rate limits, audit-hash race**; **#658** deal creation `stage_name`/`stage`, tax rate, custom fields; **#653** metrics collection, sync file logging, Grafana; **#656** Docker root/legacy-peer-deps/.dockerignore/standalone; **#3280/#3281/#3282** RLS counts/seed-password/destructive-gating; **#3403/#3409/#3153/#3111/#3246/#2527/#1063/#216**; `.agents FEAT-001` **crons process suspended/trial_expired/cancelled**; `EXPERT-AUDIT` items. **#681/#683…; #537-#553 merged/pending** (confirmation dialogs, no-unsafe-JWKS, Zod, migration safety, re-exports, etc.).

**Feature/UX vs promises:** **#431/#440/#433** **listed OPEN but implemented** (`convert-to-invoice`,`invoices/[id]/pdf`,`invoices/[id]/send`,`contract-renewal-check`) **→ `AGENTS.md` stale**; **#435** portal; **#436** embeddable widget+analytics; **#465** bulk; **#482** select-all; **#665** data-tables; **#664** contacts; **#655** API-format+a11y; **#654** loading/error pages; **#158** notifications; **#152/#154** Follow-Up + AI auto-followup opt-in; **#450/#451/#460/#461/#462/#465/#422/#429/#430/#490/#491/#492/#493/#495/#496/#488/#489/#469/#440/#431/#433/#435/#436/#450/#451/#460/#461/#462/#465/#422/#401/#399/#239/#219/#173/#98/#93/#684**. **#654** `app/(marketing)` has own `error/loading` + global. **#460 i18n**. **#461 PWA**.

**Pricing/module docs conflicts:** `docs/planning/MODULE_ACTIVATION_PLAN`, `MASTER_PLAN`, `docs/adr/0006 Proposed`, `lib/marketing/modules.ts` mirror-but-diverge, `pricing.ts` "only file" but DB/Stripe win, `app.superadmin.plans`, `app.api.superadmin.plans`, `app.superadmin.modules`, `app.api.superadmin.plans.[id].offerings`, `forceEnabled`, DB `manifest.pricing`, `STRIPE_PRICE_*`, `app.api.tenant.billing.modules`, `app.api.tenant.billing.modules`, `app.api.tenant.modules`.

**Policy notes in repo relevant to truth:** `AGENTS.md` `Verify before claiming done`, `no stubs in production`, `deterministic-first`, `RLS sacred`, `Never push main`, `Closes #N`, `guard census`, file-size ratchet `#1843/#422`, marketing pages shrunk, `no NOT-VERIFIED`. **Not required for this review.**

---

## 6. Marketing-hygiene problems (not necessarily product bugs, but truth-in-advertising risks)

1. **Internal contradictions** (§4-A2 + list): `no contact bands` vs `maxContacts`; `no per-record` vs `maxDeals`; `Unlimited*` vs `maxUsers/maxAutomations/maxForms`; `no overage invoice` true but **caps**; `no syncing` vs `email-sync two-way` + calendar + analytics; `no tracking` vs Sentry+analytics+visitor+email; `no newsletter` vs `app.api.track`; `no advertising` true; `Free read-only` vs `trial_expired`; `nothing deleted` vs retention-window-deletion (legal); `no trial countdown` vs trial; `no card` vs legal payment-method; `PDF or CSV` vs `CSV`; `CSV` vs `CSV+PDF`; `SOC 2 aligned` vs `SOC 2 reporting`; `SOC 2 attestation no` + `SOC 2 reporting`; `Custom roles from Pro`; `White label true` vs `Limited`; `Webhook Free Limited`; `Gmail/Outlook/WhatsApp Add-on`; `Pro` vs `Professional`; `Enterprise Custom` vs `199`; `13` vs `14`; `Beta`; `Helpdesk`; `/features/revenue`; `automation-pro pages`; `email-sync`; `no uptime` + `SLA`; `no 24/7`; `non-Ent no-uptime` + `Ent SLA`; `14/30 days` legal vs `no trial length` + `no contractual uptime`; `no contact bands` vs `HubSpot contact bands` comparison; `not sold` vs `no tracking`; `no marketing` vs `no newsletter`.
2. **"No asterisks…if it ships today" + no `NOT-VERIFIED`** vs **`email-sync`, `SOC 2 reporting`, offline `queued actions`, `unlimited`, mocks, `/features/revenue`, trial FAQ.** Strong intent; gaps in execution.
3. **No automated marketing-truth check** (counts, connector list, module `includedIn` vs registry, plan matrix vs `plans`, `SOC2`, `email-sync`, `PDF/CSV`, `unlimited`, `no tracking`, links `/features/revenue`, `/tenant/automation/builder`, `AGENTS` stale).
4. **Illustrative mocks rendered as real UI** self-disclaimed `not customer metrics`, `hand-built…mirrors a real screen`; capability-implying labels (`Download PDF`,`Send for signature`,`Public link active`,`SLA met`,`CSAT`,`immutable`,`Restore tested`,`Revocable`,`Isolated`,`Weighted forecast`,`AI credits`,`Approve & send`,`Suggested reply`,`Audit trail`,`1,284 runs`,`SLA 42m`,`Won 350`,`Conversion funnel`,`QT-2048`,`Total $5,875.20`,…). **Not real metrics; don't screenshot as such; generate from seeded demo.**
5. **Compare pages** good honesty rules but manually maintained matrix + `based on publicly documented…confirm` + `review quarterly`. `COMPARE_OVERVIEW` `White label✓` vs `Limited`; `multi-workspace Ent` vs no parent account; `field-level from Pro`.
6. **Legal vs pricing not reconciled** §7-C.
7. **`modules.ts` "mirror registry" but diverges; `pricing.ts` "only file" but runtime DB/Stripe wins.**
8. **`AGENTS.md` stale** on **#431/#440/#433** + `#430/#429/#216/#120...`; **`MODULE_ACTIVATION_PLAN`.**
9. **`SOC 2` wording split.** **`email-sync`.** **`automation-pro`.** **`service-helpdesk Beta`.** **`Pro/Professional`.** **`Custom vs 199`.** **`tour /features/revenue`.** **`CSV`.** **`PDF`.** **`unlimited`.** **`no contact bands`.** **`no tracking`.** **`offline`.** **`support`.** **`regional`.** **`cookies`.**
10. **PR policy + guard census + ratchet** (`AGENTS.md`): marketing copy in `lib/marketing`, `app/(marketing)`, `components/marketing`, files 500-line; `marketing-*` tests; **not verified against tests here.**

---

## 7. Not promised but arguably **missing important things**

### 7.1 Product completeness

- **Gmail/Outlook mailbox sync** (promised! §4-A1) — **build or remove.**
- **Offline mutation queue / background sync** (promised `queued actions`) — **build.**
- **Native mobile app** (PWA only; "installable" not app-store).
- **Shared enterprise account / one billing across workspaces** (promised) — **no parent account.**
- **Hard usage caps by default** (`USAGE_LIMITS=on`); **no overage protection guarantee**; **AI hard-stop**; **clear prepaid vs metered**.
- **Regional data residency / private region** (promised) — **no verifiable region product; self-host ≠ region.**
- **SOC 2 / ISO / HIPAA / PCI attestation** — **not claimed; no artifact in repo.**
- **Numeric uptime / 24-7 / guaranteed response** — **not promised; only contractual.**
- **Auto-generated Meet/Zoom/Teams links** (only `meetingUrl`).
- **Full API parity + uniform envelope + central middleware + bounded exports** (#655/#652/audit).
- **Per-field CRM encryption + app-level at-rest + managed key-rotation + no-training provider contracts.**
- **i18n completeness + marketing translation.** **A11y full WCAG.** **Cancellation/retention export UX + retention cron verified.**
- **Production plans/modules/Stripe/RLS/USAGE_LIMITS verified.** **Backups actually run+restored.** **Sub-processor list/DPA signed.**

### 7.2 Marketing hygiene to add

Automated truth test; reconcile §4-A2; single **SOC 2** wording; fix **`email-sync`**; single source packaging; fix **`/features/revenue`**,**`PDF/CSV`**,**`Beta`**,**`Pro/Professional`**,**`Custom/199`**,**`13/14`**,**`unlimited`**,**`no contact bands`**,**`no tracking`**,**`offline`**,**`immutable`**,**`isolation`**,**`automation-pro`**,**`AGENTS`**; separate **"no extra charge"** vs **"no limit."**; generated seeded demo not mocks; reconcile **trial** + **legal**; `no NOT-VERIFIED`.

### 7.3 Known backlog blocking honesty (not marketing-only)

**#664,#680,#685,#683,#657,#652,#661,#684,#682,#666,#667,#663,#658,#653,#656,#460,#461,#654,#655,#422,#665,#158,#152,#154,#431/#440/#433(stale),#435,#436,#465,#482,#684, `.agents FEAT-001`, `EXPERT-AUDIT`,** **`USAGE_LIMITS`,`STRIPE_*`,`ENCRYPTION_KEY`,`DEFAULT_TRIAL_DAYS`,`NEXT_PUBLIC_*`,`forceEnabled`, prod `plans`,`tenant_modules`, RLS role, backups run, TLS/at-rest, regional, DPA, no-training, legal, competitor, runtime.**

### 7.4 My-method limits

Static; nothing run; no DB; no full test/build; prod/infra/legal/provider unverified; **not a legal audit; not runtime truth.**

---

## 8. Concrete recommendations

1. **`email-sync`:** ship Gmail/Outlook mailbox sync **or** downgrade claim + remove $15 + `enabled`; flip `docs/adr/0006` to Accepted.
2. **One pricing source of truth:** reconcile `pricing.ts` PLAN_MATRIX ↔ `modules.ts` `includedIn/addOn` ↔ `registry.pricing` ↔ `seed-dev PLAN_ROWS` ↔ **prod `plans`** ↔ **Stripe** ↔ legal; fix Starter-unlimited, Pro-name, Enterprise-custom-vs-199, `price` vs `included`, whether add-on `price` actually bills; `forceEnabled`.
3. **`USAGE_LIMITS=on`** in prod (or restate limits advisory); fix `unlimited`; document `max*`; **`maxAutomations` hard check**; separate **"no extra charge"** vs **"no cap."**
4. **Trial wording:** match `trial_expired` + redirect + no-Free-downgrade; block `/api` if read-only promised; filter expired tenants in crons; note **14d**; reconcile legal.
5. **Trial→Free→read-only FAQ** fix.
6. **Security wording narrower:** field-encryption scope; at-rest/in-transit infra; immutable→append-only+hash-chain + `#684`; RLS runtime + no-central-middleware + `#664`; `#657/#652/#661/#683/#682`; SOC2-not-attested; **no-training** verify; **regional Not verifiable**; support-staff verified.
7. **Cookie wording:** no _advertising_ tracking; disclose **Sentry + first-party analytics + `nucrm_anon_id/vid` + email tracking + visitor tracking**; reconcile `no tracking` + `visitor tracking` + `no marketing`.
8. **Offline:** remove `queued actions` or implement sync; `PWA not native`.
9. **Multi-workspace:** reword or add shared account + enterprise-under-one-subscription.
10. **Platform/feature wording:** `service-helpdesk` `Beta`; `Helpdesk`; `Pro`/`Professional`; `PDF/CSV`; scheduled `CSV`+`PDF`; `CSV` vs `PDF`; `/features/revenue`→`quote-to-cash`; `automation-pro.pages`→`/tenant/workflows`; `13/14`; `revenue`; `Custom roles`; `White label`; `Webhook Free Limited`; `SOC 2`; `email-sync`; `ai-assistant Claude`→multi-provider; `groq/ollama/brevo/razorpay/payu/docusign/hellosign` optional marketing.
11. **`AGENTS.md` cleanup** stale #431/#440/#433 etc; `MODULE_ACTIVATION_PLAN`.
12. **Automated claim verification + production truth sources.**
13. **Clear repo backlog** §5.
14. **Mocks** not metrics.
15. **Legal reconcile.**

---

## 9. Source map

**Marketing:** `app/(marketing)/**`, `components/marketing/**`, `lib/marketing/{site,home,tour,pricing,security,integrations,modules,compare,solutions,abetworks,features,features/catalog,features/pillars,text,tints}.ts`, `app/(marketing)/legal/*`, `app/(marketing)/layout`, `app/robots.ts`, `app/sitemap.ts`, `app/(marketing)/contact`, `components/marketing/mocks`, `cookie-consent`.
**Platform:** `app/tenant/**`, `app/api/**`, `app/portal/**`, `app/superadmin/**`, `app/p/**`, `app/public`, `app/forms`, `app/lead-capture`, `app/auth`, `app/setup`, `app/api-docs`, `app/docs`, `app/health`, `app/offline`, `app/not-found`, `app/error`, `app/global-error`, `app/loading`.
**Lib:** `lib/**` incl `ai`,`automation`,`modules`,`usage`,`billing`,`stripe`,`webhooks`,`audit`,`db/rls`,`rbac`,`auth`,`sso`,`field-encryption`,`crypto`,`dlp`,`ip-whitelist`,`compliance`,`backups`,`restore`,`email`,`whatsapp`,`calendar-sync`,`esignature`,`currency`,`forms`,`i18n`,`integrations`,`plugins`,`pdf`,`cron`,`branding`,`errors`,`sanitize-dompurify`,`security`,`undo`,`use-delete-with-undo`.
**Data/infra:** `drizzle/schema/**`, `drizzle/migrations/**`, `scripts/seed-dev.ts`, `scripts/seed/**`, `worker.ts`, `proxy.ts`, `realtime.ts`, `instrumentation*.ts`, `sentry-*`, `public/manifest.json`, `public/sw.js`, `public/visitor-tracker.js`, `nginx.conf`, `Dockerfile`, `deploy/**`, `docker-compose*`.
**Repo truth/docs:** `AGENTS.md`, `EXPERT-AUDIT-REPORT.md`, `ARCHITECTURE.md`, `SECURITY.md`, `docs/**` incl `agent-plans`, `adr`, `planning`, `PRODUCT_VISION`, `api-envelope-state`, `DEPLOYMENT`, `.kiro/steering`, `.agents/tasks`.
**Not verified:** production runtime, DB rows, Stripe, infra TLS/at-rest/regional, backups execution, RLS role, env, legal, provider contracts, competitor current facts.

---

## 10. Bottom line

Your marketing is **deliberately truthful** and **mostly accurate**; the **highest-value work** isn't rewriting every line but **(1) not selling `email-sync` unless you build it**, **(2) reconciling pricing/packaging + `USAGE_LIMITS` + trial wording**, **(3) sharpening security/offline/multi-workspace/SOC2/tracking wording**, **(4) clearing the repo's own blocking issues (#664/#657/#652/#661/#684/#683/RLS/middleware/#685/#680…)**, **(5) adding automated marketing-truth checks + a single source of truth**, and **(6) verifying production facts (`plans`, Stripe, `USAGE_LIMITS`, infra, RLS, backups, DPA, no-training, competitor, legal) before publishing.** Everything I checked that isn't flagged above is genuinely shipping; caveats in §0 apply.

---

_Generated 2026-12-05. Static review; not a legal audit; not runtime verification._
