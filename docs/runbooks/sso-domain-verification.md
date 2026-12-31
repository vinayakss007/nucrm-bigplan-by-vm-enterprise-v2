# SSO domain verification

Since finder3 #1, an email domain listed on an SSO provider counts only after the
workspace proves it controls the domain over DNS. Before this, any workspace admin
could list any domain, point the provider at their own IdP and sign in as any user
with that email, platform super admins included.

## What changed

- `POST`/`PATCH /api/tenant/sso/providers[/:id]` store a server-generated token per
  domain in `config.domain_verification` (`{ "<domain>": { token, verified_at } }`).
  The request body cannot set it. Removing a domain drops its verification.
  Responses list each domain's `txt_host`, `txt_value` and `verified` flag.
- `POST /api/tenant/sso/providers/:id/verify-domain` with `{ "domain": "acme.com" }`
  checks the TXT record and marks the domain verified. It answers 409 if another
  workspace already verified it (one owner per domain, checked under an advisory
  lock). Re-activating a provider whose domain another workspace verified meanwhile
  also answers 409.
- `GET /api/auth/sso/start` routes an email only to a provider that verified its
  domain.
- The callbacks (`/api/auth/sso/callback` and the legacy `/api/auth/sso/[provider]`):
  - never sign in a platform super admin;
  - refuse when the IdP sends `email_verified: false`;
  - unverified domain: sign in only an existing, active member of the provider's
    workspace who belongs to no other workspace; never create or link an account;
  - verified domain: may create a user, or link an existing user who is not a member,
    with a least-privilege role. A member an admin removed is still refused.

No database migration: the state lives in the provider's JSON `config`.

## Migrating existing providers

Every provider created before this change has no verification entry, so all its
domains are unverified, and email-based SSO start returns 404 for them. Existing
members who belong only to that workspace can still sign in through the legacy
`/api/auth/sso/[provider]` route.

To restore email-based SSO, a workspace admin:

1. Re-saves the provider (`PATCH /api/tenant/sso/providers/:id` with the same body).
   This creates a token for each listed domain.
2. Reads `domain_verification[].txt_host` / `txt_value` from the response and adds
   the record, for example:
   `_nucrm-sso-challenge.acme.com  TXT  "nucrm-sso-verification=<token>"`
3. Calls `POST /api/tenant/sso/providers/:id/verify-domain` with `{ "domain": "acme.com" }`
   for each domain. A 400 means the record is not visible yet (DNS propagation).

The settings page (`app/tenant/settings/sso`) uses the legacy `/api/tenant/sso` route,
which stores no domains, so it has no verification UI yet.

## Not covered yet

- SSO logins do not run the password login's TOTP, 2FA-policy or IP allow-list checks.
  They rely on the IdP's MFA.
- Verification is checked once; the TXT record is not re-checked periodically.
