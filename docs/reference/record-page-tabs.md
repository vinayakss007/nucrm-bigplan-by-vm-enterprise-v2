# Record Page Tabs

<!--
  NuCRM Enterprise — Property of abetworks.in
  Copyright (c) 2026 abetworks.in. All Rights Reserved.
  Proprietary & confidential. Unauthorized copying or distribution is prohibited.
-->

> Applies to the contact, lead and deal record pages. Canonical order for
> record pages, pinned by `tests/dashboard/record-tab-order-4710.test.tsx`
> (#4710 acceptance item 4).

## Canonical order

| # | Slot           | Meaning                                                                 |
| - | -------------- | ----------------------------------------------------------------------- |
| 1 | `overview`     | The record itself: fields, stage, owner, key facts.                       |
| 2 | `conversation` | The activity/conversation stream (notes, calls, emails, timeline).       |
| 3 | `tasks`        | Open work items attached to the record.                                  |
| 4 | `followups`    | Scheduled follow-ups attached to the record.                             |
| 5 | `related`      | Related records: leads, deals, tickets, calls, billing, notes.           |
| 6 | `history`      | Audit/edit history and the record's timeline.                            |

Entity-specific tabs (forecast, documents, …) come **after** the standard
slots. A page that lacks a slot simply skips it — a page never invents a tab
just to fill the row (contact, for example, has no `overview` tab; the
conversation stream is its landing tab).

## Per-page tab order

| Page    | Rendered tab ids, left to right                                                                                          | Notes                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Contact | `activity` (Conversation), `emails` (synced mail, Conversation slot), `tasks`, `followups`, `leads`, `deals`, `tickets`, `calls`, `billing`, `history`                | Related records share the `related` slot and keep their relative order; `billing` is there too, so `history` stays last. |
| Lead    | `overview`, `activities` (Conversation), `notes`                                                                          | Already canonical; only the Conversation label was normalised.                             |
| Deal    | `overview`, `activities` (Conversation), `tasks`, `related`, `timeline` (History), `forecast`, `documents`                 | Forecast and documents are entity-specific, so they follow the standard slots.            |

The page keeps its own tab id (`activity`, `activities`, …) because it drives
the `activeTab` state; the id maps to a slot in
`components/tenant/records/record-tab-order.ts`.

## Not yet standardised

Company, project and ticket record pages still define their own tabs. They
are blocked on a schema migration (the same blocker that kept the shared Next
Action block, #4743, off them), so they are deliberately out of scope here.
When they land, add their ids to the slot map and a row above, and extend the
test.

## Adding or moving a tab

1. Give the tab an id and map it to a slot in `record-tab-order.ts` if it is a
   standard slot; leave it unmapped if it is entity-specific (it then sorts
   last, preserving its relative order).
2. Keep the page's declaration order readable, but rely on `orderRecordTabs`
   for the rendered order.
3. Update the per-page table above and the expectation in
   `tests/dashboard/record-tab-order-4710.test.tsx` in the same PR.
