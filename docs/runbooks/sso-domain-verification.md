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

To restore email-based SSO, a workspace admin uses **Settings → Single Sign-On**
(`/tenant/settings/sso`). The page lists every provider that has email domains under
"Domain verification", with a warning banner while any domain is unverified:

1. For a provider saved before this change (no TXT record shown), select
   **Generate TXT records**. This re-saves the provider unchanged
   (`PATCH /api/tenant/sso/providers/:id`) so the server creates a token per domain.
2. Copy the TXT record name and value shown for each domain (copy buttons) and add the
   record at the DNS provider, for example:
   `_nucrm-sso-challenge.acme.com  TXT  "nucrm-sso-verification=<token>"`
3. Select **Check DNS** next to the domain. It calls
   `POST /api/tenant/sso/providers/:id/verify-domain` and shows the result:
   - verified: the domain shows "Verified" and email-based SSO start works for it;
   - "TXT record not found yet" (400): the record is not visible yet (DNS propagation),
     try again later;
   - "Another workspace has already verified this domain" (409): another workspace owns the domain, and it cannot be verified here.

The same steps work over the API: re-save with `PATCH /api/tenant/sso/providers/:id`,
read `domain_verification[].txt_host` / `txt_value` from the response, then call
`POST /api/tenant/sso/providers/:id/verify-domain` with `{ "domain": "acme.com" }`.

The panel reads `GET /api/tenant/sso/providers`. The provider form further down the
page still saves through the legacy `/api/tenant/sso` route, which replaces the
provider's stored `config`: saving a provider there drops its `email_domains` and
`domain_verification`. The panel says so next to each provider.

## Not covered yet

- SSO logins do not run the password login's TOTP, 2FA-policy or IP allow-list checks.
  They rely on the IdP's MFA.
- Verification is checked once; the TXT record is not re-checked periodically.
