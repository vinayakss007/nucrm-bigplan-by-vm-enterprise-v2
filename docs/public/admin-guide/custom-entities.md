# Custom Entities

Define your own record types — investors, properties, partners, assets, anything your business
tracks — with their own fields, and store records of each type.

> 👤 **Tenant admin** — requires the `settings.manage` permission. Find it under
> **Data & Trash → Custom Entities** (`/tenant/custom-entities`).

---

## Why

Some things you track are not leads, deals, or tickets. A custom entity is a lightweight record
type for those: you name it, choose its fields once, and then add as many records as you need.
Each type is isolated to your workspace, and every record belongs to your tenant.

---

## Create a record type

1. Open **Custom Entities** and choose **New record type**.
2. Give it a **name** (shown everywhere), a **slug** (stable identifier used by the API), an
   optional description and icon.
3. Add one or more **fields**. Each field has a name, a type, and an optional *required* flag.

Field types: `text`, `number`, `boolean`, `date`, `email`, `url`, `phone`, `select`, `json`.
A `select` field takes its options as a comma-separated list; a `json` field stores a raw JSON
object for structured data.

The type is created immediately. Its slug cannot be reused by another type in the same workspace.

---

## Manage records

Open a record type from the list to see its records.

- **Add** a record: **New record**, fill the fields, save. Required fields must be present, and
  values are coerced to the field type before they are stored.
- **Edit** a record: open it from its row. Saves are guarded against a concurrent edit — if
  someone else changed the record since you opened it, the save is refused with a conflict
  message instead of overwriting their change.
- **Delete** a record: the row's delete action (a confirmation is required).

List reads are paginated (`limit`, `offset`); the page loads the newest 100 records.

> Deleting a **record type** removes the definition and makes its records unreachable. The
> confirmation names the type, and there is no UI to restore it afterwards.

---

## API

All routes require a session and `settings.manage`, and are tenant-scoped: an id that belongs to
another workspace answers `404`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/tenant/custom-entities` | List record types |
| `POST` | `/api/tenant/custom-entities` | Create a type (`slug`, `name`, `fields[]`, …) |
| `GET` | `/api/tenant/custom-entities/{id}` | One type and its field definitions |
| `PATCH` | `/api/tenant/custom-entities/{id}` | Update name/description/fields |
| `DELETE` | `/api/tenant/custom-entities/{id}` | Delete a type |
| `GET` | `/api/tenant/custom-entities/{id}/rows` | List records (`limit`, `offset`) |
| `POST` | `/api/tenant/custom-entities/{id}/rows` | Create a record |
| `PATCH` | `/api/tenant/custom-entities/{id}/rows/{rowId}` | Update a record (`_expectedUpdatedAt` for conflict detection) |
| `DELETE` | `/api/tenant/custom-entities/{id}/rows/{rowId}` | Delete a record |

Responses use the workspace envelope (`{ data }`); failures use `{ ok: false, error: { code,
message } }`.

---

## Related

- [Branding & Customization](./branding-and-customization.md) — custom fields on the built-in records
- [Team & Roles](./team-and-roles.md) — who holds `settings.manage`
