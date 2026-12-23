# Go-Live Runbook — P0 Operational Blockers

> **Purpose:** one ordered, copy-paste checklist an operator follows on the
> production VM to clear the **ops-only P0 launch blockers** from the Launch
> Readiness Checklist (#1479). These are the items that cannot be closed by
> merging code — they are actions performed on your infrastructure with the
> scripts already shipped in this repo.
>
> **Audience:** whoever owns the production VM (root/sudo + DNS + Stripe access).
>
> The P0 **code** blockers (billing #1462/#1463/#1464, lead conversion #1454)
> are already fixed and merged on `main`. This runbook is the remaining half.

---

## v1.0.0 blockers — measured status (2026-12-22)

The 1.0.0 go-live plan (#2543) names five blockers. None of them can be closed by a
PR: they are GitHub admin settings, host access, or account rotations. This table is
the current measurement; the commands for each are below.

| Blocker                         | Measured status                                                                                                                                                                   | What remains                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **#2299** deploy hop            | **OPEN.** Latest Deploy run `50782074397` (2026-12-21) failed at pre-flight with `DEPLOY_HOST is unset or empty`. Earlier runs died on `TCP :22 … NO reply` (stale host address). | Re-point the three `DEPLOY_*` secrets at the current host, confirm the host topology, re-run Deploy.      |
| **#2302** abandoned credentials | **OPEN.** Tracked tree re-scanned clean on 2026-12-14 and 2026-12-18 (no live-looking credential). No rotation of the exposed admin login / DB superuser / setup key is recorded. | Rotate them and prove the old values fail. #4384 tracks the rotation/scrub.                               |
| **#2305** branch protection     | **OPEN.** Protection API measured 404 on 2026-10-03; an agent token gets 403, so re-check as a repo admin.                                                                        | Apply the `main-green-only` ruleset (or classic protection).                                              |
| **#1477** billing E2E           | **OPEN.** The harness exists (`docs/billing-lifecycle-test.md`); no run against a live instance is recorded.                                                                      | Needs a running instance (#2299) plus Stripe TEST keys; run `npm run test:billing` and record the output. |

Adjacent items, not among the five: the **live** migration-backlog apply is still
pending a maintenance window (§7a; the repo-side runner is merged in #3783), and
**#2542** (alert delivery / release identity) still needs the Sentry token and a
live host. Repo-side, its Alertmanager webhook receiver now runs in compose and
forwards to Slack when `SLACK_WEBHOOK_URL` is set (#4960); a real paging channel and
applying the config on the host (`--force-recreate`) stay with the owner.

### Repo-side verification record (2026-12-22, scratch Postgres 18)

Proven on a throwaway database built from the migration chain (`postgres:18-alpine`,
`nucrm_app` provisioned by `db:provision-app-role`), **not on the live host**. It says
the tree is ready to deploy; it says nothing about the host, the live data or Stripe.

| Check                   | Command                            | Result                                                             |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| Fresh schema from chain | `npm run db:bootstrap`             | 161/161 journal entries, 319 RLS policies over 232 tables           |
| Chain / status          | `db:status`, `db:verify-chain`     | 0 pending, 0 schema drift                                           |
| RLS isolation (app role)| `db:verify-isolation`              | enforced: 199/199 `tenant_isolation`, 232/232 FORCE RLS             |
| Data integrity          | `db:verify-integrity`              | 200 referential + 100 tenant checks, 0 violations; audit chain clean |
| Backup → restore        | `backup.sh` then `--restore`        | restored copy matched source exactly (rows, 319 policies, ledger)   |
| Integration suite       | `npx vitest run tests/integration`  | 445 passed, 12 skipped (they used to skip without a database)       |

The run found and fixed two repo defects: `lead_warming_events` had no policy named
`tenant_isolation` (#4968) and 15 register citations had drifted (#2416).
Not covered by any of it: the deploy hop (#2299), the live database's contents,
Stripe billing (#1477), and the credential rotation (#2302).

### #2299 — make the deploy hop work

The Deploy workflow targets a **pm2 + git checkout** host: it expects a working copy
at `$HOME/nucrm-bigplan-by-vm-enterprise-v2` and restarts the pm2 apps. `AGENTS.md`
describes the current host as running the app in **Docker Compose** instead. Confirm
the shape before setting the secrets, or SSH will succeed and the workflow will abort
with its explicit "deployment-model mismatch" message.

```bash
# 1. On the deploy target: decide the topology and get its CURRENT address.
#    The address is EPHEMERAL (changes on reboot); if SSH to it does not answer,
#    it may be a NAT-gateway address rather than the instance's public IP (#3270).
curl -s ifconfig.me
docker ps --format '{{.Names}}'      # Docker shape: app runs as containers
pm2 list                           # pm2 shape: web/worker/cron/realtime

# 2. As a repo admin, point the secrets at that host. Values are write-only;
#    `gh secret list` only ever shows the names. If they are scoped to the
#    `production` environment (the deploy job names it), add --env production.
gh secret set DEPLOY_HOST --body "<VM_PUBLIC_IP>"
gh secret set DEPLOY_USER --body "<ssh user>"
gh secret set DEPLOY_SSH_KEY < ~/.ssh/<deploy key>
gh secret list

# 3. Prove SSH and the target layout before dispatching (no 30s masked timeout):
ssh -i ~/.ssh/<deploy key> <ssh user>@<VM_PUBLIC_IP> \
  'echo ok; test -d $HOME/nucrm-bigplan-by-vm-enterprise-v2/.git && echo repo-ok; command -v pm2'

# 4. Re-run Deploy for main and watch it.
gh workflow run deploy.yml --ref main
gh run watch
```

If step 1 shows Docker and no pm2, decide first: point `DEPLOY_HOST` at the pm2 VM,
or move the deploy job to `docker compose up -d --build`. The workflow refuses to
pretend otherwise.

Acceptance (#2299): a merge to main turns Deploy green and the host's
`/api/health` reports the new build.

### #2302 (rotation half) — retire the burned credentials

The file half is done: no tracked file carries the old host or login (guarded by
`tests/unit/deploy-host-literals-2302.test.ts`). Redaction cannot un-leak a value that
is in public git history, so the old ones stay compromised until rotated. Do these in
one window:

1. **Application admin login** (the shared account): change its password on every
   environment it ever worked in, and enable MFA. Proof is a **failed** login with
   the old password, not a grep.
2. **Database / migration superuser**: rotate at the provider console, then update
   the owner-side secrets that use it (deploy host, `BACKUP_DATABASE_URL`-style
   environments).
3. **Access token in the deploy host's git remote**: on that host run `git remote -v`
   (never paste the URL anywhere public). If it embeds a token, replace it and revoke
   the token in GitHub → Settings → Developer settings:

   ```bash
   # on the deploy host, inside the checkout:
   git remote set-url origin https://github.com/vinayakss007/nucrm-bigplan-by-vm-enterprise-v2.git
   ```

4. **Make reuse visible**: enable `log_connections` on Postgres and keep it 7 days.
5. **History / visibility decision** (record it in #1479): leave the history and
   accept the values as burnt (rotation makes it harmless), or rewrite and force-push.
   #4384 tracks the rotation/scrub.

### #2305 / `main-green-only` ruleset

Current policy (`AGENTS.md`) expects a `main-green-only` ruleset: PR required,
**0 approvals**, all 22 `ci.yml` jobs plus `Codacy Security Scan` required. The older
`docs/runbooks/branch-protection.md` describes a 1-approval classic rule; pick one
model deliberately. Bots cannot do this (403), so it must be applied as an admin.

```bash
# Verify as admin first: 404 = unprotected, 403 = your token is not admin.
gh api repos/vinayakss007/nucrm-bigplan-by-vm-enterprise-v2/rulesets \
  --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
gh api repos/vinayakss007/nucrm-bigplan-by-vm-enterprise-v2/branches/main/protection \
  --jq '{admins: .enforce_admins.enabled, checks: .required_status_checks.contexts}'
```

Apply it with the command in `docs/runbooks/branch-protection.md` (Option A) or the
GitHub UI (Option B).

Acceptance: the API returns 200, a direct push to `main` is rejected, and a PR with a
red required check cannot merge.

### #1477 — verify billing end-to-end (Stripe TEST mode)

The harness is `npm run test:billing`; field notes live in
`docs/billing-lifecycle-test.md`. It needs a **running instance** (so it sits behind
#2299) with a seeded admin and tenant, plus Stripe TEST keys. It refuses `sk_live_`.

```bash
export STRIPE_TEST_SECRET_KEY="sk_test_..."     # must start with sk_test_
export STRIPE_WEBHOOK_SECRET="whsec_..."
export APP_URL="https://<running instance>"
export TEST_ADMIN_EMAIL="<seeded admin email>"
export TEST_ADMIN_PASSWORD="<its password>"     # the SEED_PASSWORD it was seeded with
export SUPERADMIN_EMAIL="<superadmin>"          # recommended: uncached tenant reads
export SUPERADMIN_PASSWORD="<...>"
export TEST_TENANT_ID="<real tenants.id>"       # pin it: never the subscriptions row id
export STRIPE_PRICE_STARTER_MONTHLY="price_..." # optional plan-mapping assertions
npm run test:billing
```

Record the final `Passed / Failed / Total` line and the date in #1477. Step 6b
(dunning retry cap) SKIPs unless the tenant has a `subscriptions` row; seed one first
if you want it exercised. Acceptance: exit code 0 with every step PASS, or a
documented list of failing steps with fixes linked.

---

## Blockers this runbook clears

| Item  | Blocker                                      | Script / action                            |
| ----- | -------------------------------------------- | ------------------------------------------ |
| #1125 | Exposed secrets never rotated                | `deploy/generate-secrets.sh` + fill `.env` |
| #1036 | Firewall not configured (all ports open)     | `deploy/scripts/setup-firewall.sh`         |
| #1040 | No real domain / self-signed TLS             | `deploy/scripts/setup-ssl.sh`              |
| #1474 | DB TLS not enforced in prod template         | verify `.env` (template already fixed)     |
| #1038 | No database backups                          | `deploy/scripts/backup.sh` + cron          |
| #1476 | No **restore drill** (backups unverified)    | restore into a scratch DB (below)          |
| #2305 | Branch protection on `main` (**repo owner**) | see "v1.0.0 blockers" above                |

Do them **in order** — later steps assume the stack from earlier steps is up.

---

## 0. Preconditions

```bash
# On the VM, in the repo root. Confirm you can reach Docker and the compose file.
docker compose -f deploy/docker-compose.production.yml config >/dev/null && echo "compose OK"
```

- You have `sudo`/root on the VM.
- You control DNS for the domain you will point at this VM.
- You have your Stripe dashboard open (for the webhook + live-key step).

---

## 1. #1125 — Rotate ALL secrets (do this FIRST)

The old secrets must be treated as compromised. Generate fresh ones and write
them into `.env`. Nothing else in this runbook is safe until this is done.

```bash
# 1. Generate a full set of fresh secrets.
bash deploy/generate-secrets.sh | tee /root/nucrm-secrets-$(date +%F).txt

# 2. Start from the production template and fill in EVERY <<<REQUIRED>>> value.
cp deploy/.env.production .env
#   - paste the generated JWT_SECRET, SESSION_SECRET, ENCRYPTION_KEY, SETUP_KEY,
#     CRON_SECRET, EMERGENCY_RECOVERY_KEY, POSTGRES_PASSWORD, GRAFANA_ADMIN_PASSWORD,
#     METRICS_SECRET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
#   - set DOMAIN, ACME_EMAIL, NEXT_PUBLIC_APP_URL, ALLOWED_ORIGINS
#   - set the real Stripe live keys + webhook secret (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, price IDs)
#   - set RESEND_API_KEY (#1041) so transactional email actually sends
```

**Rotate the values that live OUTSIDE `.env` too — generating new strings is not
enough if the old ones still work somewhere:**

- **Database password** — change the actual Postgres role password to the new
  `POSTGRES_PASSWORD`, then confirm `DATABASE_URL` matches:
  ```bash
  # host-Postgres (production topology):
  sudo -u postgres psql -c "ALTER ROLE nucrm WITH PASSWORD '<new POSTGRES_PASSWORD>';"
  ```
- **Encryption key (`ENCRYPTION_KEY`)** — this decrypts stored API keys / SSO
  secrets / AI provider keys. If any tenant secrets were already encrypted with
  the OLD key, rotating it makes them undecryptable. If this is a fresh launch
  with no real tenant data yet, just set the new key. If you already have
  encrypted data, re-encrypt it before swapping (or accept tenants must re-enter
  their integration keys).
- **Grafana admin password**, **Redis password** (if set), **any cloud/S3 keys**
  that were in the leaked file — rotate at the provider.
- **JWT_SECRET** — rotating it invalidates all existing sessions (everyone is
  logged out). That is correct and desired after a leak.

**Verify no secret is tracked by git (should already be clean):**

```bash
git ls-files | grep -E '^\.env' && echo "!! tracked env file — remove it" || echo "OK: only .env.example is tracked"
```

> `.gitignore` already blocks `.env*` except `.env.example`, and the leaked
> `.env`/`.env.local` are not in git history. Rotation is the remaining action.

---

## 2. #1474 — Confirm DB TLS is enforced

The prod template is already correct; just confirm your filled-in `.env` kept it:

```bash
grep -E '^DATABASE_URL=|^DATABASE_SSL=' .env
# EXPECT: DATABASE_URL=...sslmode=require   and   DATABASE_SSL=true
# Never ship sslmode=disable to production.
```

If Postgres runs on the host, make sure it actually has TLS on (see
`deploy/postgres/postgresql.conf` / `docs/postgres-hosting-and-recovery.md`).

---

## 3. Bring the stack up

```bash
docker compose -f deploy/docker-compose.production.yml up -d
docker compose -f deploy/docker-compose.production.yml ps   # all healthy?
```

---

## 4. #1040 — Real domain + valid TLS

1. Point an **A record** for your domain at the VM's public IP and wait for it to
   resolve (`dig +short crm.yourdomain.com`).
2. Issue the certificate (nginx must be up from step 3 to answer the ACME
   challenge on :80):

```bash
# Uses DOMAIN + ACME_EMAIL from .env. Idempotent.
bash deploy/scripts/setup-ssl.sh
# First-time tip: dry-run against LE staging to avoid rate limits, then real:
#   bash deploy/scripts/setup-ssl.sh --staging
#   bash deploy/scripts/setup-ssl.sh
```

Verify:

```bash
curl -sSI https://crm.yourdomain.com | head -1     # expect: HTTP/2 200 (or 301->200)
```

---

## 5. #1036 — Lock down the firewall

Reduce the public surface to SSH + HTTP + HTTPS only. Run **as root on the VM**:

```bash
sudo bash deploy/scripts/setup-firewall.sh
#   --ssh-port 2222   if you use a non-default SSH port
#   --iface ens3      if your external NIC is not eth0 (Docker bypass hardening)
#   --backend firewalld   force firewalld (auto-detected on RHEL/Oracle Linux)
#   --dry-run             print the exact rules without applying them
```

**Verify from OUTSIDE the VM** (another machine) — every internal port must be
refused:

```bash
bash deploy/scripts/setup-firewall.sh --verify <VM_PUBLIC_IP>
# PASS = only 22/80/443 open; 5432/6379/9000/9090/3001/9187/... all closed.
```

> The script also hardens Docker's `DOCKER-USER` chain so a mis-published
> container can't bypass the host firewall (UFW or firewalld). If Docker wasn't
> running when you first ran it, re-run after step 3.

---

## 6. #1038 — Backups (create + schedule)

**Take a backup now and confirm it's non-empty and uploaded:**

```bash
bash deploy/scripts/backup.sh            # full pg_dump -> local + S3/MinIO
ls -lh /var/backups/nucrm/               # a fresh nucrm_backup_*.dump exists
```

**Schedule it daily** (the script keeps the last `BACKUP_KEEP_LOCAL`, default 7):

```bash
sudo crontab -e
# add (run at 02:30, after the app's 02:00 per-tenant logical backup):
30 2 * * * cd /path/to/repo && bash deploy/scripts/backup.sh >> /var/log/nucrm-backup.log 2>&1
```

**Offsite copy:** MinIO on the same VM is NOT disaster recovery. Sync
`/var/backups/nucrm` (or the `db/` prefix in the bucket) to an external provider
(S3/B2/etc.) so a VM loss doesn't lose the backups too.

---

## 7. #1476 — Restore DRILL (a backup you haven't restored is not a backup)

Prove the dump actually restores. Do this into a **scratch** database, never the
live one:

```bash
LATEST=$(ls -t /var/backups/nucrm/nucrm_backup_*.dump | head -1)

# Create a throwaway DB and restore into it (host-Postgres example):
sudo -u postgres createdb nucrm_restore_test
sudo -u postgres pg_restore --dbname nucrm_restore_test --clean --if-exists --no-owner "$LATEST"

# Sanity-check row counts on a couple of core tables:
sudo -u postgres psql -d nucrm_restore_test -c "SELECT count(*) FROM tenants;"
sudo -u postgres psql -d nucrm_restore_test -c "SELECT count(*) FROM contacts;"

# Clean up the scratch DB:
sudo -u postgres dropdb nucrm_restore_test
```

Say who counted, on every number in that block (`#3280`). Run as written it is honest:
`sudo -u postgres` is the scratch database's owner and the dump restores row security with
it. Repeat the same two queries through `$DATABASE_URL` and `contacts` answers `0` on a
database that restored everything — `nucrm_app` is not the owner and Row Level Security is
enabled there, so only `tenants` reads honestly, on its `USING (true)` policy. Either keep
counting as `postgres`, or arm the session (`PGOPTIONS='-c app.is_super_admin=true'`), or
run `npm run db:count -- contacts`, which asks the catalog what the table allows and prints
both contexts side by side.

Record the drill date + result. Re-drill after any major schema migration.
For a full DR walkthrough (rebuild-from-scratch, single-org restore) see
`docs/runbooks/disaster-recovery.md` and `docs/runbooks/restore-one-organization.md`.

The in-app restore of the live DB is the `--restore` path (destructive, prompts
for confirmation):

```bash
bash deploy/scripts/backup.sh --restore /var/backups/nucrm/<file>.dump
```

---

## 7a. #2537 — Apply the migration backlog (owner action)

The live database is behind the journal; the only automated migrate step lives
in the Deploy workflow, which has never succeeded (#2299). **Fix #2299 first.**
This is a maintenance-window operation, not a merge — several pending entries
rewrite RLS policies and enforce `NOT NULL` on populated tables.

Full procedure, safety gates, simulation and troubleshooting:
[`docs/runbooks/migration-backlog-apply.md`](./migration-backlog-apply.md).

```bash
export DATABASE_URL=<live app url>
export BACKUP_DATABASE_URL=<bypass role url>   # PP-014: FORCE RLS
export BACKUP_LOCAL_DIR=/var/backups/nucrm    # durable, never /tmp

npm run db:status                             # re-measure; never trust an old count
npm run db:apply-backlog -- --dry-run         # read-only: measure + classify
bash deploy/scripts/backup.sh && npm run backup:verify   # prove the restore point
npm run db:apply-backlog -- --yes             # dump → apply → re-measure → record
npm run db:status                             # must say Pending: 0
```

Do not use `npm run db:verify-chain` for this apply, and do not hand-edit the
ledger. If a migration aborts, keep the printed restore point, capture the
failing statement and open a register entry.

### Apply record (fill in after the real run)

| Date                              | Starting pending | Journal entries | Restore point | Result | Operator |
| --------------------------------- | ---------------- | --------------- | ------------- | ------ | -------- |
| _not yet applied — pending #2299_ |                  |                 |               |        |          |

Paste the `db:apply-backlog` record line here and re-run the six PP-061 paths
from `docs/infra/PREPROD-ISSUE-REGISTER.md` before calling the host fixed.

---

## 8. #2305 (was #1475) — Branch protection on `main` (REPO OWNER, one-time)

Not on the VM — done in GitHub settings by the repo owner. Follow
`docs/runbooks/branch-protection.md` (require PR review + status checks, block
force-push/deletion on `main`).

---

## 9. #2541 — Cut the release (tag == version == one commit)

`.github/workflows/release.yml` is what makes "we released vX.Y.Z" a verifiable
statement. It fires on a `v*.*.*` / `v*.*.*-*` tag push (or a `workflow_dispatch`
naming a tag), and before it creates anything it fails the run unless all of
these hold:

- the tag exists and is semver-shaped;
- the tagged commit is an **ancestor of `main`** (no releasing an unmerged branch);
- that commit's own `package.json` version **equals the tag** — this is the check
  that would have failed `v0.9.0`, whose version bump was committed separately;
- CI already went green for exactly that SHA;
- `LAUNCH_GATE_STRICT=1 npm run launch-gate` passes against a database built from
  the migration chain (`npm run db:bootstrap`), which makes a SKIP a failure
  instead of a shrug.

Two habits, and the workflow is the reason they are not optional:

1. **Bump and tag in the same commit.** Land the `package.json` version bump on
   `main`, let CI pass, then tag the commit that carries it. Never tag an older
   commit and bump afterwards.
2. **No GA tag while any P0 in the go-live tracker is open.** A `-alpha`/`-beta`
   tag is a prerelease and is not a stability claim; `v1.0.0` is, and its entry
   criteria are listed in #2543.

**This workflow does not deploy.** `deploy.yml` updates the VM from `main` by
git + pm2 and, per #1425, deliberately never consumes a tag, a release asset or
an image. The release is the audit record; the ship path stays
merge → CI green → `deploy.yml`.

---

## Final go/no-go gate

Run the shipped gate in **strict** mode (the mode `release.yml` runs — stages 4-6
must actually execute, not skip) and confirm health before onboarding a paying
customer:

```bash
# Needs a reachable database and a running server, exactly like the workflow:
#   npm run db:bootstrap -- --yes && npm run db:seed && npm run build && npm run start
LAUNCH_GATE_STRICT=1 npm run launch-gate   # scripts/launch-gate.sh, 6 stages
curl -sS https://crm.yourdomain.com/api/health | jq .
```

Without `LAUNCH_GATE_STRICT=1`, stages 4-6 SKIP silently, and a skipped stage is
never a passed stage.

**Do not take a paying customer until every box above is checked** and the P0
billing items in #1479 are verified end-to-end in Stripe test mode (#1477).

---

## Quick reference — what each shipped script does

| Script                             | What it does                                           | Re-runnable      |
| ---------------------------------- | ------------------------------------------------------ | ---------------- |
| `deploy/generate-secrets.sh`       | Prints a fresh set of all secrets                      | yes              |
| `deploy/scripts/setup-firewall.sh` | UFW/firewalld + Docker edge hardening; `--verify <ip>` | yes (idempotent) |
| `deploy/scripts/setup-ssl.sh`      | Let's Encrypt cert (self-signed fallback)              | yes (idempotent) |
| `deploy/scripts/backup.sh`         | Full pg_dump → local + S3; `--restore <file>`          | yes              |
| `deploy/scripts/health-check.sh`   | Post-deploy health probes                              | yes              |
| `npm run launch-gate`              | Consolidated pre-launch green gate                     | yes              |
