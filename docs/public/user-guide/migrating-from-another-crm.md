# Migrating from Another CRM

Bringing data in from HubSpot, Salesforce, Pipedrive, Zoho or any other CRM that
can export CSV. The goal is a complete, verifiable move with a rollback window.

> **Audience:** workspace admins or the person running the migration for a customer.

---

## 1. What can be imported

| Object                                                                   | How          | Where                      |
| ------------------------------------------------------------------------ | ------------ | -------------------------- |
| Companies                                                                | CSV import   | Settings → Import / Export |
| Contacts                                                                 | CSV import   | Settings → Import / Export |
| Deals                                                                    | CSV import   | Settings → Import / Export |
| Leads                                                                    | CSV import   | Settings → Import / Export |
| Tasks                                                                    | CSV import   | Settings → Import / Export |
| Notes, activities, tickets, quotes, invoices, attachments, custom fields | API / manual | REST API with an API key   |

Not everything has a CSV door. Plan the API work for the rest, or leave it and
keep the old CRM read-only as an archive.

---

## 2. Before you touch any data

1. **Create the workspace** and invite at least one admin.
2. **Create the scaffolding first** so the import maps onto real values:
   - pipelines and stages (deals),
   - tags,
   - custom fields,
   - users and roles for owners.
3. **Take a source export and a backup** of the old CRM.
4. **Agree a freeze window** (or a cutover date) with the customer.
5. **Keep the source id** of every record in a column (or an `external_id`
   custom field) so anything can be traced back.

---

## 3. Export from the source CRM

Every object becomes one UTF-8 CSV file.

| Source     | Where to export                                               |
| ---------- | ------------------------------------------------------------- |
| HubSpot    | Settings → Import & Export → Export; one CSV per object       |
| Salesforce | Reports, or Data Export Service for a full dump               |
| Pipedrive  | Settings → Export data → choose entities                      |
| Zoho CRM   | Setup → Data Administration → Export                          |
| Others     | Look for "Export CSV" per module; ask support if it is hidden |

Notes:

- Export **all** records, including archived/deleted if the customer wants them.
- Keep dates in ISO form (`YYYY-MM-DD`) where possible.
- Do not rename headers by hand unless you have to; the mapper understands
  common aliases (`email_address`, `company`, `owner`, `deadline`, …).

---

## 4. Map the columns

The import screen shows the source columns and lets you map each one to a
NuCRM field, with a live preview.

Minimum required columns:

| Object    | Required     |
| --------- | ------------ |
| Contacts  | `first_name` |
| Companies | `name`       |
| Deals     | `title`      |
| Leads     | `first_name` |
| Tasks     | `title`      |

Useful mappings:

- **Deals** link to people and companies through `contact_email` and
  `company`; the deal appears in the right record only when those are mapped.
- **Owners** must be real users: map owner emails to existing members
  (`assigned_to` takes a user id).
- **Stages / pipelines** must already exist with the same names.
- **Amounts** should be plain numbers (`5000`, not `$5,000`).

---

## 5. Import in dependency order

```
Companies  →  Contacts  →  Leads  →  Deals  →  Tasks
```

Then handle the API-only objects (notes, activities, tickets, attachments).

Rules of thumb:

1. First pass: **skip duplicates** on.
2. Second pass (enrichment): **update existing** on, after fixing the CSV.
3. Chunk large files (a few hundred rows at a time) and read the result
   counters after each chunk: `imported / updated / skipped / errors`.
4. A row with an error is skipped, not fatal: fix it and re-import just that
   chunk with update-existing.

---

## 6. Verify

- [ ] Row counts per object match the source (minus deliberately skipped rows).
- [ ] Spot-check ten records per object: owner, stage, amount, dates.
- [ ] Open a company and confirm its contacts and deals are linked.
- [ ] Run duplicate detection on contacts and merge the obvious pairs.
- [ ] Check reports/dashboards show the expected totals.
- [ ] Send one test email and confirm it arrives.

---

## 7. Cutover

1. Re-import anything changed in the source since the first export
   (update-existing).
2. Repoint the domain, email, webhooks and integrations.
3. Recreate API keys and re-register third-party integrations.
4. Invite the team with the right roles.
5. Keep the old CRM **read-only** for one or two weeks as a reference.

---

## 8. Rollback

- The source CRM is untouched until the cutover step: nothing is lost by
  importing.
- Imported rows can be deleted in bulk (they land in Trash and can be restored).
- Keep the per-chunk CSVs and result logs so a bad chunk is easy to undo.

---

## 9. Known limits

- Plan limits (max contacts) apply to imported contacts and leads.
- Custom fields are not part of the CSV importers; use the API.
- Attachments/files are not migrated by CSV.
- Email history from the old CRM is not imported.
- Public links, tokens and history from the old system cannot be preserved.

---

## 10. Who does what

| Step                                | Owner               |
| ----------------------------------- | ------------------- |
| Provide export, decide what moves   | Customer            |
| Prepare workspace, pipelines, roles | Admin               |
| Run imports, verify, fix rows       | Migration operator  |
| Cutover and old-system freeze       | Customer + operator |
