# Migration Ledger Recovery (post-stamp verification)

Issue #1969 (follow-up to #966), extended by #2450 (push vs dump, and
attributing a failed stamp). This documents the empty-ledger recovery
path in `scripts/migrate.ts` and what to do when it refuses to stamp.

## When recovery kicks in

`db:migrate` takes a session-scoped advisory lock, then inspects the
ledger drizzle actually consults: `drizzle.__drizzle_migrations`. If the
ledger is empty **and** the journal has entries, migrate decides between:

1. **Fresh DB** — no app schema present → run every migration for real.
2. **Recovery (stamp)** — schema present, both markers exist
   (early marker: table `api_key_usage`; late marker: column
   `backup_records.last_verified_at`) **and RLS covers the schema**, which is
   how a dump-restored database is told apart from a `db:push`/`db:sync` one
   (#2450). A journal-migrated schema wears RLS on nearly every table (measured
   225 of 227); a lone stray policy — an integration suite installs one on
   `activities` to prove an RLS behaviour (#2455) — is not coverage. Stamp all
   journal entries instead of replaying DDL over live tables.
3. **Push-provisioned (refuse before stamping, #2450)** — markers match but the
   schema has no RLS across it (`scripts/migrate-recovery.ts`,
   `classifyProvisioning`). `drizzle-kit push` creates tables and columns only,
   so this schema has no RLS policy and no SQL function: the journal never ran
   here. Stamping would label an unprotected database as migrated, so migrate
   exits 1 naming the missing object classes and `npm run db:bootstrap`, and
   writes no ledger row.
4. **Partial schema (refuse)** — early marker present, late marker
   missing. Stamping would cement drift; replaying would run 0000_init
   over live tables. Migrate exits 1 and asks for a decision.

## Post-stamp verification (#1969)

After stamping, `scripts/migrate.ts` symbolically replays every journal
file's DDL (CREATE/DROP TABLE, ADD/DROP/RENAME COLUMN, RENAME TABLE —
dynamic SQL inside `DO $$` blocks is excluded) to build the set of
tables and columns the journal claims exist, then compares it against
`information_schema`. Any mismatch:

- prints the missing objects grouped by the journal entry that promised them,
  with the total count and per-entry counts (#2450 AC4) — 21 bare function
  signatures tell you nothing to fix; `0032_missing_db_functions — 16 object(s)`
  tells you which file to read,
- **truncates the seeded stamp** so the next run doesn't see a
  "migrated" ledger,
- exits non-zero before any "All migrations applied successfully" line.

Treat a verification failure as: this DB is NOT at the stamped state.

## Recovery procedure for a failed stamp / new-region restore

1. Take a backup of the affected database before touching anything
   (`scripts/backup-db.sh`).
2. Identify the drift from the reported missing objects — usually a
   partial `db:push` or a restore from an older dump.
3. Preferred fix: replay the missing migrations by hand from
   `drizzle/migrations/NNNN_*.sql` (they are idempotent-guarded with
   IF NOT EXISTS where possible), then re-run `npm run db:migrate`.
4. Alternative for a restorable system: wipe the schema and restore
   from the latest verified dump, then run `npm run db:migrate` so the
   ledger matches history exactly.
5. After any recovery, run `npm run db:drift-check` and
   `npm run db:verify-integrity` and only then route traffic back.
   `db:drift-check` compares the restored database to `drizzle/schema` column by
   column as well as table by table, so it is the check that notices a dump
   restored from a revision whose `ALTER`s the journal never carried — a restore
   that "has all the tables" and still refuses an `INSERT` (#2499's shape).

Never manually insert rows into `drizzle.__drizzle_migrations` — that
recreates exactly the blind-stamp hazard this check exists to catch.

## Fresh-build proof (#2538 Option A, measured 2026-12-12)

The empty-to-schema path above is proven on every PR, not only by following
the recovery procedure by hand:

- The CI job `Migration chain + schema equality (#2538)`
  (`.github/workflows/ci.yml`) provisions a throwaway postgres:16-alpine
  database, replays the full journal into it with `npm run db:verify-chain`,
  screens the result against `drizzle/schema` with the same invocation's
  schema-equality screen (#3826), and finally runs a negative control
  (`scripts/schema-gate-negative-control.ts`) that must turn the gate red on
  a planted defect (#3827). The job is in the required-checks list the
  auto-merge enabler verifies before enabling auto-merge.
- `db:verify-chain` is a proof harness, not a deploy mechanism: it uses the
  `db:bootstrap` replay engine (`scripts/migrate-fresh.ts`) and is only ever
  pointed at a throwaway database. `db:migrate` remains the production
  runner; the verifier exists so "a fresh database can be built from the
  chain, and what it builds is the declared schema" is a checked fact
  instead of a comment (the pre-#2538 state recorded in
  `docs/migration-chain-state.md`).
- After a restore by the procedure above, the same equality screen is the
  acceptance test: `db:drift-check` against the restored database must exit
  0 before traffic returns (step 5 above), and `guard:chain` polices the
  manifest itself (155 entries at 653c4329d, no new defects).
