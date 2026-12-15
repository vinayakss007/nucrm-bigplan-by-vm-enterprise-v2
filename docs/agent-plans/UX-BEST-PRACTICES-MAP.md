# UX Best-Practices Map

> What the industry currently recommends, mapped one-to-one against the issues
> this project has found. Compiled 2026-12-15. Each row ends in an issue, so the
> map is a work queue, not an essay.

## Sources read

**CRM UX:** [OriginUX CRM UX best practices](https://www.originux.com/resources/blog/crm-software-ux-design-best-practices-and-examples),
[ANODA CRM design guide](https://www.anoda.mobi/ux-blog/designing-effective-crm-system-anoda-ux),
[Eleken CRM UX principles](https://www.eleken.co/blog-posts/crm-ux-design),
[Gummble CRM app UI examples](https://gummble.com/blog/crm-app-ui-design-examples),
[UI/UX design services CRM record anatomy](https://uiuxdesignservices.us/blog/crm-ux-design/),
[Nutshell user-friendly CRM](https://www.nutshell.com/blog/most-user-friendly-crm),
[Glow CRM design guide](https://glow.team/blog/how-to-design-a-crm-system),
[UITop CRM UX practices](https://uitop.design/blog/best-ux-practices-for-crm-and-internal-business-systems).

**Workflow UX:** [Prismatic workflow builder tips](http://prismatic.io/docs/embed/workflow-builder/preparing-for-embedded-workflow-builder),
[Ingot UI workflow automation design](https://ingotui.com/blog/workflow-automation-ui-design),
[Dtail Studio "build the log first"](https://dtailstudio.com/blog/workflow-automation-ux-design),
[Fuselab workflow UI](https://fuselabcreative.com/ai-workflow-ui-design-management-automation),
[UX Patterns Guide automation rule builder](https://uxpatternsguide.com/patterns/automation-rule-builder).

**AI-in-CRM UX:** [Destination CRM permissions](https://www.destinationcrm.com/Articles/Web-Exclusives/Viewpoints/Before-You-Give-an-AI-Agent-Write-Access-to-Your-CRM-Answer-These-Four-Questions-177511.aspx),
[Consultevo AI workflow design](https://consultevo.com/integrate-ai-into-crm-workflow-design-guide),
[Buda reviewable AI updates](https://buda.im/blog/ai-agents-crm-automation),
[CRMown AI approval workflow](https://crmown.com/ai-approval-workflow),
[Droptica human approval](https://www.droptica.ai/blog/human-approval-ai-crm-workflows),
[Dureach agent permissions](https://dureach.com/en/best-practices/ai-agent-permissions-for-crm-workflows),
[ZINQ safe read/write plan](https://zinq.ai/blog/crm-connected-ai-agent).

---

## 1. CRM core

| #   | Principle                                                                              | What we found                                                                                                | Issue        | Status       |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------ | ------------ |
| 1   | Design around the **next best action**                                                 | Actionable work scattered across 8 surfaces; no queue; sidebar has no counts                                 | #4708        | open         |
| 2   | A strong **record page**: persistent header, timeline, related, quick actions, AI card | Contact has 10 tabs plus conversation; lead/deal/company/project/ticket each differ; no next-action block    | #4710        | open         |
| 3   | **Dashboards drive action**, not just numbers                                          | Widgets are informational (stats, recent, pipeline, invoices); no "needs attention" view                     | #4708        | open         |
| 4   | **Fast, forgiving data entry**                                                         | Inline edit exists in Data Explorer; capture channels disagree (forms → contacts, chat → contact named lead) | #4623        | open         |
| 5   | **Progressive disclosure** on fields                                                   | Forms show every field; only 2–3 matter per stage                                                            | #4710, #4709 | open         |
| 6   | **Navigation by job, not table**; saved views as the model                             | 68 sidebar destinations; saved views exist but are not a navigation primitive                                | #4709        | open         |
| 7   | **Global search** is the primary navigation                                            | Search page + `Cmd+K` exist; NL search shipped                                                               | #4692        | done (#4694) |
| 8   | **Onboarding and empty states**                                                        | Onboarding UI is a redirect to an empty dashboard although the API exists                                    | #4711        | open         |
| 9   | One home per concept, no duplicate entry points                                        | Two "Integrations", four docs surfaces, two meeting editors, AI hub + 9 subpages                             | #4707        | open         |
| 10  | Communication inside the record                                                        | Inbox, WhatsApp, conversation projection shipped                                                             | #4620, #4626 | done         |
| 11  | Role-specific default views                                                            | RBAC exists; dashboards/nav defaults are not role-shaped                                                     | #4709        | open         |

## 2. Workflow / automation

| #   | Principle                                                 | What we found                                                   | Issue | Status       |
| --- | --------------------------------------------------------- | --------------------------------------------------------------- | ----- | ------------ |
| 12  | **Event triggers must actually fire**                     | Event workflows never ran; two systems never met                | #4624 | done (#4676) |
| 13  | **Templates from common use cases**, named by outcome     | No recipe gallery; the create form is a blank canvas            | #4625 | open         |
| 14  | **Describe it** → AI drafts, human edits                  | AI fills the create form from a sentence                        | #4713 | done (#4714) |
| 15  | **Status, preview, dry run, run history, undo**           | Run tables exist; no tenant UI reads them; Test requires a save | #4737 | open         |
| 16  | **Failure paths visible** on the canvas                   | No if-this-fails branch UI; errors only in logs                 | #4737 | open         |
| 17  | Versioning / rollback / impact before publish             | Not implemented                                                 | #4737 | open         |
| 18  | Plain-language rule summary                               | Trigger label only; no "When X, do Y" summary                   | #4737 | open         |
| 19  | Validate internally; keep trigger/action meaning distinct | Vocabulary now matches the engine; dead options removed         | #4713 | done (#4714) |

## 3. AI in CRM

| #   | Principle                                                          | What we found                                                                   | Issue               | Status |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------- | ------ |
| 20  | **Deterministic rules for hard conditions; AI only for ambiguity** | Architecture already follows this (plan parsers with fallbacks)                 | —                   | holds  |
| 21  | **Three tiers: change / recommend / never** per action             | No AI action policy; no approval queue                                          | #4738               | open   |
| 22  | **Approval before consequential writes**                           | Approvals infrastructure exists (#0148) but nothing routes AI proposals into it | #4738               | open   |
| 23  | **Undo + audit for every AI action**                               | AI activity is logged; no undo, no per-record AI history UI                     | #4738               | open   |
| 24  | Separate **read / prepare / propose / execute** permissions        | MCP tools are read-only; gateway credits are enforced; no per-action policy     | #4738               | open   |
| 25  | Validate the structured result before writeback                    | Every AI plan parser validates; invalid → no-op fallback                        | #4692, #4695, #4713 | done   |
| 1b  | AI prepares, human approves (the whole product thesis)             | Draft/approval pattern exists for drafts; no queue for actions                  | #4738               | open   |

---

## 3. Already fixed in this cycle

| Issue       | Fix                                                                                   |
| ----------- | ------------------------------------------------------------------------------------- |
| #4618       | One navigation registry + reachability guard (#4648)                                  |
| #4619       | Locked nav items show why (#4650)                                                     |
| #4620       | WhatsApp workspace inbox (#4654)                                                      |
| #4622       | Inbound warming replies enter the AI pipeline (#4689)                                 |
| #4624       | Event-triggered workflows actually run (#4676)                                        |
| #4626       | One conversation projection across all touchpoints (#4651)                            |
| #4627       | Custom entity UI (#4736)                                                              |
| #4635–#4639 | Project related panel, bulk export, OpenAPI link, meetings calendar sync, meetings UI |
| #4692       | Natural-language search (#4694)                                                       |
| #4695       | Natural-language reports (#4696)                                                      |
| #4701       | Back controls no longer dead-end; 12px dashboard labels (#4703)                       |
| #4705       | Back-to-app link in documentation (#4706)                                             |
| #4698       | AI action vocabulary admitted by the DB (#4699)                                       |
| #4716       | Field-permission camelCase alias leak (#4717)                                         |

## 4. Priority order

**P0 (the product stops feeling siloed):**
#4708 Next Actions · #4711 Onboarding · #4737 Workflow trust surface · #4738 AI approval queue · #4621 Email reply ingestion

**P1 (polish that compounds):**
#4707 One home per concept · #4709 Declutter navigation · #4710 Record next action · #4623 Capture unification · #4625 Flow recipes · #4628 Booking pages

**P2:** the remaining AI-everywhere children (live-chat agent, WhatsApp intent, MCP AI tools, form triage, plugin AI discovery).

## 5. How to verify in the real environment

The sandbox can run the full stack when Postgres + Redis are up (see this session's setup):

```bash
npm run test:integration                 # 445 passed on a real database
npx tsx scripts/simulate-basecrm-acceptance.ts   # 40/40, needs dev server on :3100 and TRUST_PROXY=true
npm run sim:superadmin-roles             # 18/18, needs a SIM tenant + super admin
npx playwright test --workers=1          # serial, matching CI
```
