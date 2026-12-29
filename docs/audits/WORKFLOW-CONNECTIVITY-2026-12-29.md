# Workflow connectivity: does NuCRM work as one flow or as separate modules?

Date: 2026-12-29. Method: read the record pages, APIs, database links (`drizzle/schema`), automation engine (`lib/automation`), public offer/booking/form endpoints and the 13 industry templates (`lib/modules/industry-templates.ts`).

## Short answer
The sales chain is connected: **Lead → Contact/Deal → Quote → Invoice → Payment**, and the contact page has Billing and Tickets tabs. After the sale the chain stops: orders, contracts, projects and subscriptions are islands, and the company page showed only contacts, leads and deals. Automations can only create tasks and deals, so they cannot carry work from one module to the next. That is why the app feels siloed.

## How real work flows (all industries)
```
Capture → Qualify → Sell → Agree → Deliver → Bill → Support → Renew/Upsell
 (form,    (lead,    (deal,   (quote/   (project,   (invoice,  (ticket,   (subscription,
  booking,  score,    stages)  offer,    order,      payment)   portal)    new deal)
  chat)     assign)            contract)  tasks)
```
Each arrow should be one click (or automatic) and carry the customer, company, deal, line items and amounts forward.

## What is connected today

| Step | Works | Evidence |
|---|---|---|
| Form submit → contact + activity + `form.submitted` trigger | Yes | `app/api/forms/submit/route.ts` |
| Booking → contact + meeting + task + activity | Yes | `lib/booking/create.ts` |
| Lead → contact + optional deal | Yes | `leads/[id]/convert`, convert dialog on lead page |
| Deal → quote ("Create Quote"), deal shows its quotes and invoices | Yes | `deal-detail-client.tsx`, `deal-related-panel.tsx` |
| Quote → invoice | Yes | `quotes/[id]/convert-to-invoice` |
| Invoice → payments → `invoice.paid` trigger | Yes | `invoices/[id]/payments` |
| Ticket links contact, company, deal, lead | Yes (schema) | `support_tickets` has `contact_id company_id deal_id lead_id` |
| Deal won → webhook + automation trigger | Yes | `deals/[id]/route.ts:401,493` |

## Where the chain breaks

| # | Gap | Effect on users | Evidence |
|---|---|---|---|
| G1 | **Company page is not a 360° view.** It shows contacts, leads and deals only. *(Correction: the contact page does have Tickets and Billing tabs covering invoices, orders, contracts, subscriptions and quotes; the first version of this report missed them.)* | A B2B account's quotes, invoices, orders, contracts and tickets were reachable only module by module. | `app/tenant/companies/[id]/page.tsx` |
| G2 | **Accepting an offer does nothing downstream.** It sets the quote to `accepted` and writes one activity. Deal stays in its stage, no invoice/order draft, no `quote.accepted` trigger, owner is not told. | The best moment in sales (customer said yes) needs manual work in 3 places. | `app/api/public/offers/[publicToken]/accept/route.ts` |
| G3 | **Projects have no link to deal, contact or company.** `projects` only has `owner_id`. | Won work cannot be handed to delivery. Agencies, consultants, builders, IT services lose the thread. | `drizzle/schema/projects.ts` |
| G4 | **Contracts are not linked to deals or quotes**, and no "Create contract" from a deal or accepted quote. | Legal step is retyped. | `contracts` has `contact_id company_id` only |
| G5 | **Orders are a dead end.** Quote → "Convert to Order" opens the orders list; the order page has no link to its quote or invoice although `orders.quote_id/invoice_id` exist. | Fulfilment and billing do not meet. | `app/tenant/orders/[id]` |
| G6 | **Service subscriptions (recurring billing) are not linked to contact, deal or invoices** in the UI. | Renewals and upsells start from zero. | `app/api/tenant/subscriptions` → `serviceSubscriptions` |
| G7 | **Automations cannot move work between modules.** Actions: create_task, create_deal, send email/SMS/WhatsApp, notify, webhook, tag, assign, update field, sequence, approval, AI draft. Missing: create quote/invoice/project/ticket/contract, move deal stage. Missing triggers: `quote.sent/accepted/declined`, `contract.signed`, `ticket.resolved`, `project.completed`, `subscription.renewing`, `invoice.overdue`. | Users cannot build "when X happens, start Y" across the business. | `lib/automation/engine.ts:42-51`, `workflow-executor.ts` |
| G8 | **Industry templates are a pipeline + fields + 1-2 task automations.** 21 automations in 13 templates; triggers only contact/deal events. | Picking "Real Estate" does not give a real-estate flow (viewing → offer → contract → commission invoice). | `lib/modules/industry-templates.ts` |
| G9 | **Next Actions only lists follow-ups, tasks and tickets.** Not: quote awaiting reply, invoice overdue, offer accepted with no invoice, deal won with no project. | The daily "what do I do now" list misses the hand-offs that get dropped. | `app/api/tenant/next-actions/route.ts` |
| G10 | **The flow crosses module gates.** A Free/Starter workspace may own deals but not `sales-quotes`, so the next step is locked mid-flow. | Fine as an upsell, but the deal page should say "Next: send a quote (Quotes module)" instead of hiding it. | `sidebar-nav.ts` module tags |

## The same gaps by industry

| Industry | Real flow | Breaks at |
|---|---|---|
| Real estate | Enquiry → viewing booked → offer → under contract → closed → commission invoice | G2, G4, G8 (stage "Under Contract" creates no contract; "Closed" no invoice) |
| Agency / consulting / IT services | Lead → proposal → signed → project → milestones billed → support | G2, G3, G4, G7 (no project from won deal; milestone billing manual) |
| Clinic / healthcare / wellness | Booking → visit → invoice → follow-up visit → membership | G1, G6 (patient view lacks invoices/visits/plan) |
| Education / coaching | Enquiry form → counselling call → enrolment (quote) → fee invoices (instalments) → support | G2, G6, G7 (instalments = subscriptions, not linked) |
| E-commerce / distribution | Lead/B2B buyer → quote → order → invoice → delivery → returns ticket | G5, G1 |
| SaaS | Signup → trial → paid → onboarding project → tickets → renewal | G3, G6, G7 (no renewal trigger) |
| Insurance / financial services | Lead → needs analysis → proposal → policy (contract) → premium (subscription) → renewal | G4, G6, G7 |
| Recruitment | Applicant / client → interview → offer → placement → invoice | G2, G8 |

## Recommended fixes, in order (most value for least work)

1. **Customer 360 on contact and company pages (G1).** One "Related" panel listing deals, quotes, invoices (with balance due), orders, contracts, tickets, projects, subscriptions, documents, each with "+ New" pre-filled. The deal page already does this for quotes/invoices (`deal-related-panel.tsx`); reuse it. *Small–medium, no schema change.*
2. **Offer accepted = real hand-off (G2).** On accept: move deal to the won stage (or next stage), notify owner, fire `quote.accepted`, show "Create invoice / order / contract / project" on the quote. *Small.*
3. **Link projects, contracts, subscriptions to contact/company/deal (G3, G4, G6).** Add nullable `contact_id`, `company_id`, `deal_id` (and `quote_id` on contracts) with RLS; "Create project/contract from deal" buttons that copy customer and amount. *Medium, migration.*
4. **Cross-module automation (G7).** Triggers: `quote.sent/accepted/declined`, `invoice.overdue`, `contract.signed`, `ticket.resolved`, `project.completed`, `subscription.renewing`. Actions: `create_invoice_from_quote`, `create_project`, `create_ticket`, `move_deal_stage`. *Medium.*
5. **"Stuck hand-offs" in Next Actions (G9).** Accepted quote without invoice, won deal without project, overdue invoice, quote with no reply in N days. *Small once 2–3 exist.*
6. **Real industry flow templates (G8).** Per industry: pipeline + stage → record mapping (e.g. real estate "Under Contract" → create contract) + the automations from step 4 + a sample record set. Start with the one niche you sell first. *Medium per industry.*
7. **Orders wired both ways (G5).** Order page links its quote and invoice; "Create invoice" on order. *Small.*
8. **Mid-flow module prompts (G10).** On deal page: "Next: send a quote" with lock + upgrade when the module is off. *Small, and it sells upgrades.*

Items 1, 2, 7 and 8 need no schema change and remove most of the "separate apps" feeling.

## Status after fix pass (branch `fix/runtime-audit-2026-12-29`)

| Gap | Status | Change |
|---|---|---|
| G1 | Fixed | Company page lists the account's quotes, invoices, orders, contracts and tickets (each gated by the module's `*.view` permission). Contact page already had Billing and Tickets tabs. |
| G2 | Fixed | Offer acceptance notifies the quote creator and deal owner, fires `quote.accepted`, and the quote shows Convert to Order / Convert to Invoice / Mark deal won. |
| G3 | Fixed | Migration 0161: `projects.contact_id/company_id/deal_id`. Deal page has "Start project" (copies the deal's customer); project page shows the deal, contact and company. |
| G4 | Fixed | 0161: `contracts.deal_id/quote_id`. Deal page has "Create contract"; contracts list filters by contact/company/deal/quote (`contactId` was ignored before). |
| G5 | Fixed | "Convert to Order" stores `quote_id`; new `POST /api/tenant/orders/[id]/convert-to-invoice` (locked, idempotent, copies lines); order page links quote and invoice. |
| G6 | Fixed | Subscriptions already linked contact/company; 0161 adds `deal_id`. |
| G7 | Mostly fixed | New trigger + webhook `quote.accepted`; `invoice.paid` now also fires for payments recorded in the app (was Stripe only); new rule action `create_project` (deal won / quote accepted -> project with the deal's customer, once per deal). Still open: rule actions that create an invoice or ticket, and the same actions as visual-workflow nodes. |
| G8 | Open | Real per-industry flows. Needs the first target industry. |
| G9 | Fixed | Next Actions has "Stuck hand-offs": accepted quotes with no invoice/order, overdue invoices with a balance. |
| G10 | Fixed | Module-gated nav items locked with a reason; module 403s show "Open Modules". |

Every linked id from a request is checked against the caller's tenant (`lib/records/tenant-refs.ts`), because the new columns are plain FKs.
