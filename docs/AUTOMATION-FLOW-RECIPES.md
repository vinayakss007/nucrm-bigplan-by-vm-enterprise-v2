<!--
  NuCRM Enterprise — Property of abetworks.in
  Copyright (c) 2026 abetworks.in. All Rights Reserved.
  Proprietary & confidential. Unauthorized copying or distribution is prohibited.
-->

# Automation Flow Recipes

Prebuilt flow recipes for the visual workflow engine (#4625). A recipe is a
ready-made **draft** workflow: a trigger plus a chain of node kinds the executor
already understands. There is no second engine and no new action type —
installing a recipe is the same `POST /api/tenant/workflows` a canvas save uses.

The catalog lives in `lib/automation/flow-recipes.ts` (`FLOW_RECIPES`). Nodes use
the builder shape (`type: 'workflowNode'`, kind in `data.nodeType`, fields in
`data.config`), so a recipe opens as a normal canvas and is walked by
`lib/automation/workflow-executor.ts` exactly like a hand-built workflow.

## Recipes shipped

| Recipe | Stage | Trigger | Steps | Modules |
| --- | --- | --- | --- | --- |
| Capture → work a form lead | capture | `form.submitted` | tag inbound → acknowledgement email → first-response task → notify owner | core-crm, automation-basic, forms-builder |
| Warm → welcome and check in | warm | `lead.created` | tag nurture → welcome email → wait 2 days → check-in task → notify owner | core-crm, automation-basic |
| Engage → triage an engaged contact | engage | `contact.updated` | condition `contact.lifecycleStage = engaged` → reply task → notify owner | core-crm, automation-basic |
| Book → confirm and prep a meeting | book | `meeting.created` | set `lifecycleStage = meeting_booked` → confirmation email → prep task → notify owner | core-crm, automation-basic |
| Track → onboard a won deal | track | `deal.won` | onboarding task → notify owner → condition amount > 1000 → high-value alert | core-crm, automation-basic |
| Support → triage a new ticket | support | `ticket.created` | triage task → notify owner | core-crm, automation-basic, service-helpdesk |
| Nudge → daily follow-up sweep | engage | `schedule` (`0 9 * * *`) | follow-up review task → notify owner | core-crm, automation-basic |

## Install a recipe

**Builder:** open `/tenant/automation/builder`, expand **Start from a recipe** in
the palette, and pick one. The recipe is created as a draft and the canvas
opens on it, so it can be inspected and edited before it is enabled.

**API:**

```http
POST /api/tenant/workflows
Content-Type: application/json

{ "recipe": "capture-form-lead" }
```

The request wins over the recipe for any field it supplies, e.g.
`{ "recipe": "capture-form-lead", "name": "Inbound demo requests" }`. A recipe
never installs as active: `status` stays `draft` and `is_active` stays `false`
until the user publishes it. An unknown recipe id answers `400` with a
`VALIDATION_ERROR` envelope.

## Module gating

Each recipe declares `requiredModules`. The builder picker reads the tenant's
active modules (`useModules`) and renders a recipe locked when one is missing.
The API does not enforce the module list — the workflow is a draft and the
actions only run once it is enabled.

## Deliberately not faked

The engine has no node for these yet, so recipes leave them out rather than
pretending:

- a `message.received` trigger (reply/intent detection);
- sequence enroll/pause steps;
- a deal-stage update action (`create_deal` only creates);
- due dates on `create_task` (the action takes title, priority and assignee).

The flows stay useful because every shipped step exists and executes today;
the missing steps should be filed as separate issues.
