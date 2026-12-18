# Auth and SSO Setup

Summary: Configure authentication, admin bootstrap, and SSO providers.

Audience: Developers and architects.

EnterpriseGlue supports provider-neutral OIDC, SAML, and LDAP identity
providers. In `single` mode, configure the default scope in **Platform Settings
→ Identity Providers**, through the root provider API, or through configuration
bundles. In `pooled` mode, configure each organization in **Tenant sign-in and
identity** or through `/api/t/{tenantSlug}/identity/providers`; non-default
pooled tenant providers are not configuration-bundle managed in this slice.
For the single/default-scope configuration-bundle schemas and
entitlement-to-group assignments, see
[Configure Authorization, Identity, And Engines](./configure-authorization-and-engines.md).

Provider enablement and login enforcement are separate from access authority.
For the exact REST/headless settings contract and the UI behavior of
`manual`, `transition_to_sso`, and `sso_managed`, see
[Access Governance and Headless Configuration API](../reference/access-governance-and-headless-api.md).

## Managed Cloud email and passkey accounts

When pooled tenancy, `EG_TENANCY_CLOUD_REQUIRED`, and managed Cloud account
identity are enabled, the public Cloud sign-up page offers an email-and-passkey
method alongside configured Apple, Google, and Microsoft identity providers.
This method requires a working default outbound email configuration and an HTTPS
`FRONTEND_URL` (local `http://localhost` is permitted for development). The
frontend URL supplies the WebAuthn relying-party origin and host, so changing
its host invalidates existing passkeys unless credentials are migrated through
an explicit, separately reviewed recovery procedure.

`POST /api/auth/cloud-signup/email/request` returns the same response for new
and existing addresses. A new address receives a verification link, valid for 15
minutes; its browser proof is consumed when passkey registration completes.
An existing address receives guidance to use its current sign-in
method; matching an email never links accounts. Following the link at
`GET /api/auth/cloud-signup/email/verify` places only a short-lived HttpOnly
address-proof cookie in the browser. No account or organization membership is
created at this point. The browser then obtains user-verified, discoverable
WebAuthn options from `POST /api/auth/cloud-signup/email/passkey/options` and
submits the result to `POST /api/auth/cloud-signup/email/passkey/complete`.
The latter consumes the proof atomically, creates a verified Cloud user and
passkey, and issues a tenant-neutral Cloud account session. The new user gains
only the non-privileged authenticated-user baseline. Organization access still
requires the normal authorized onboarding, invitation, or membership path.

The neutral permission snapshot and platform Cloud identity exchange expose
only self-onboarding and, when explicitly granted and allowed by the current
policy, `platform:tenants:view` / `platform.tenants.read`. Account signup never
creates that read grant. A global application role or assignment is required;
GCP roles and matching email addresses are not application authorization.
Permission revocation or policy denial removes the advertised read action and
prevents minting another one-use read identity. Cloud-account sessions still
cannot mint `platform.tenants.manage`, gain tenant application access without
membership, or use unrelated administration routes. The snapshot version binds
its currently allowed permissions rather than only the session version.

Returning users obtain a browser-bound challenge from
`POST /api/auth/cloud-passkey/options` and submit their passkey assertion to
`POST /api/auth/cloud-passkey/complete`. The server verifies the challenge,
origin, relying-party ID, stored public key, signature, and user verification;
the challenge is single-use. Browser sessions remain subject to the existing
Cloud-account refresh and tenant-switch checks. The request and challenge
endpoints are rate limited. Operators should monitor email delivery, expired
proofs, passkey-registration failures, and sign-in failures without logging
raw proof tokens or credential material. Expired pending proofs and challenges
contain no account authority and may be pruned after their expiry.

Before disabling this method or rolling back the credential schema, provide a
verified alternative for passkey-only users. Do not drop populated passkey
tables; that would strand those accounts. Lost-passkey recovery is not
implemented by this method and must use a separately authorized identity
recovery process. This flow does not weaken the requirement for tenant SSO or
grant organization access from an email domain.

### Pooled Cloud schema transition

The passkey release is not an owner for a database still at migration
`1700000000130`. First run the signed, published compatibility owner to reach
the exact `1700000000131` dual-context ledger, and keep its verify-only runtime
as the sole routed predecessor while older tenant-GUC consumers drain. The
passkey release's restricted owner then verifies that ledger and dual-context
policy, applies `1700000000132`, verifies the exact intermediate ledger and
explicit-context policy, and only then applies `1700000000133` and grants its
runtime role access to the passkey tables. Application and worker processes are
verify-only throughout; they cannot repair a missing owner step. A failed or
interrupted owner attempt must resume only from an accepted exact ledger and
policy profile. Do not add the `0130` ledger to the passkey manifest's accepted
starting epochs, skip the intermediate policy check, or roll back the enforced
policy in place. A staging controller must attest the sole compatible
predecessor and closed old-consumer boundary before invoking the passkey owner.

## JWT and Admin Bootstrap
Required variables:
- `JWT_SECRET`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`

For production, generate a strong JWT secret:
```bash
openssl rand -base64 32
```

## Configure a direct identity provider

Create an enabled direct OIDC, SAML, or LDAP provider with secret references
only. Give every provider a user-facing sign-in name and, when useful, its
organization and accepted email domains. Provider keys remain stable machine
identifiers and are not shown as login-button labels.

The tenant login page reads the sanitized, policy-resolved
`GET /api/t/{tenantSlug}/auth/login-methods` contract. Redirect providers start
at `/api/t/{tenantSlug}/auth/providers/{providerId}/start`; LDAP submits to
`/api/t/{tenantSlug}/auth/providers/{providerId}/login`. Managed mixed-release
SaaS uses `/api/t/{tenantSlug}/auth/identity/callback` for OIDC and
`/api/t/{tenantSlug}/auth/providers/saml/callback` for SAML; self-hosted and
single-release deployments may keep the global compatibility callbacks. OIDC
binds provider, tenant, and return path
through exact HttpOnly cookie equality plus a cryptographic state nonce and
ID-token nonce. Standard OIDC providers also use PKCE. Apple uses its documented
form-post and signed-client-secret exchange; SAML carries the same context in signed, expiring
RelayState plus a short-lived HttpOnly browser transaction cookie. Production
uses `SameSite=None; Secure` so the IdP's cross-site POST can return it; the
callback clears and verifies it before parsing the assertion. The global
`/api/auth/login-methods` and provider start/login routes remain default-tenant
compatibility aliases for older clients. The older
`GET /api/auth/providers/enabled` response remains a compatibility contract
for older clients, but new clients must use `login-methods`.

Create **Identity Mappings** from stable upstream entitlements to internal groups, then grant platform, project, engine, or runtime-resource roles to those groups. Test the connection and perform a controlled sign-in before enabling SSO enforcement.

### Production endpoint policy

Before enabling a direct provider in production, add every reviewed OIDC,
SAML, or LDAP host to `EG_IDENTITY_PROVIDER_ALLOWED_HOSTS`. Production always
enforces this allowlist. OIDC discovery-derived authorization, token, and JWKS
URLs are revalidated, redirects are rejected, and response bodies are bounded.
Prefer exact token/JWKS hosts. If multiple controlled public hosts require a
wildcard, scope it below the organizational boundary (for example,
`*.login.example.com`); `*.com` and `*.co.uk` are rejected.
Private-address literals, loopback, single-label, `.local`, and Docker-local endpoints also need
`EG_IDENTITY_PROVIDER_ALLOW_PRIVATE_HOSTS=true` plus an **exact** host entry;
private-host wildcards are rejected.

The application policy validates schemes, host allowlists, and address
literals; it does not pin DNS resolution. Only allowlist names under reviewed
administrative control, and use network egress policy to block private and
cloud-metadata destinations reached through unexpected DNS answers.

Authoritative LDAP removals run through the background scheduler. Production
uses a fail-safe `SSO_DIAGNOSTICS_INTERVAL_MS=60000` cadence when the variable
is omitted, zero, or malformed; the provider's `sync.intervalSeconds` controls
how often that provider is due. Outside production, set a positive scheduler
interval explicitly when testing scheduled reconciliation.

The outbound allowlist covers connections to the identity provider. Sign-in
callbacks use the exact `FRONTEND_URL` origin or the optional
`EG_PUBLIC_API_ORIGIN` and one of the following canonical paths.

- OIDC: `/api/auth/identity/callback`
- OIDC managed tenant: `/api/t/{tenantSlug}/auth/identity/callback`
- SAML: `/api/auth/providers/saml/callback`
- SAML managed tenant: `/api/t/{tenantSlug}/auth/providers/saml/callback`

When `EG_TENANCY_CLOUD_REQUIRED=true`, every tenant-owned OIDC or SAML
provider must configure the tenant-scoped path containing that same tenant's
canonical slug. Provider updates fail validation when they omit the tenant
path, use the global compatibility path, or name a different tenant. Platform
providers and self-hosted deployments retain the global callbacks for backward
compatibility.

For a deliberately local emulator, set
`EG_ENFORCE_IDENTITY_PROVIDER_ENDPOINT_POLICY=true`, allowlist the exact local
host names, and set the private-host opt-in. This exercises production policy
without weakening it. See [Configuration](../reference/configuration.md#identity-provider-endpoint-and-pre-authentication-policy).

### Split frontend and API origins

For self-hosted company SSO on same-site HTTPS hosts, keep `FRONTEND_URL` on the
application host and configure the backend's public API origin.

```dotenv
FRONTEND_URL=https://app.test.example.com
EG_PUBLIC_API_ORIGIN=https://api.test.example.com
EG_XSRF_COOKIE_DOMAIN=test.example.com
```

Configure the browser API base to that same API origin. The frontend container
uses `EG_FRONTEND_RUNTIME_API_BASE_URL`. For static hosting, set the API base in
the frontend build or serve the runtime configuration document on the app's
origin, and include the API origin in the frontend's CSP `connect-src`. Verify
the deployed configuration and credentialed CORS with the exact app origin.
Use a trusted cookie domain per environment and avoid overlapping production
and test cookie scopes. Session and sign-in cookies are issued to the API
host. The shared domain is for the readable XSRF cookie only.

Set the saved provider callback to the API origin plus its canonical path and
register that exact URL with the identity provider. For Entra OIDC, register it
as a Web redirect URI. For a config-managed provider, update the source
`identity-providers.json` and preview it on the target backend before apply.
Sign-in must start and finish on the browser API origin for the host-only
transaction cookies to be returned. OIDC's post-logout destination is the
frontend `/login` page. SAML single logout uses its existing frontend-origin
callback policy.

Keep start and callback responses uncached at the API edge. Forward the full
callback path and query, form POST bodies, cookies, and redirect responses.
Redact authorization codes and state from edge request logs. After rolling out
both components, test from the actual frontend login page and verify an
authenticated write, refresh, logout, and administrator recovery before
enforcing SSO. For a rollback, restore the previous frontend settings,
provider callback and identity-provider registration before removing the
additional origin or reverting the backend. An in-flight sign-in may need to
restart during the switch.

### Mandatory sign-in reconciliation

Every successful direct OIDC (including Microsoft Entra ID), SAML, and LDAP
sign-in is a reconciliation run. EnterpriseGlue verifies the provider response,
updates the identity snapshot and mapped memberships, and only then issues the
browser session. The `login` trigger and `requiredForLogin: true` are mandatory
in both the API and JSON configuration; the portal displays this as a fixed
security property rather than a toggle.

For an `authoritative` identity mapping, an upstream group or app-role removal
removes only the corresponding provider-managed local membership on the user's
next successful sign-in. An `additive` mapping only adds memberships. Manual
memberships and memberships sourced from another provider are unaffected. If
reconciliation fails, EnterpriseGlue fails closed and issues no session.

Scheduled LDAP directory reconciliation, authoritative SCIM provisioning, and
applying saved membership data are supplementary ways to refresh identities
that have not signed in; they do not replace the mandatory fresh
reconciliation at sign-in. OIDC/Entra obtains fresh verified claims through
the sign-in flow. For OIDC or SAML deployments, the configured directory
client pushes background user and group lifecycle changes to EnterpriseGlue's
SCIM service-provider API. A separate vendor-specific Microsoft Graph poller
is neither required nor another competing lifecycle authority.

After a complete, non-truncated LDAP snapshot, users previously known to that
provider but now deleted, disabled, or outside the authoritative enumeration
filter are marked inactive. EnterpriseGlue removes only that provider's mapped
memberships, revokes its refresh sessions, and invalidates current access
tokens; manual and other-provider access remains. Enumeration, group-budget,
bind, or network failure is incomplete evidence and never triggers this
absence-based sweep.

### MFA assurance and conditional access

`requireMfa` policies consume only assurance from a verified authentication
result. For OIDC, configure the AMR and/or ACR values your provider issues
after MFA in `mfaAmrValues` and `mfaAcrValues`; the portable AMR defaults are
`mfa`, `otp`, `hwk`, `swk`, and `fido`. `requestedAcrValues` asks the provider
for the desired authentication context but never proves it by itself. For
SAML, `requestedAuthnContext` requests contexts and
`mfaAuthnContextValues` identifies the signed assertion contexts that satisfy
the policy. Local password, LDAP, and administrator-recovery sessions are not
silently promoted to MFA.

IP conditions accept exact IPv4/IPv6 addresses and CIDR ranges. They use the
trusted Express client address after the deployment's reviewed proxy
configuration; missing or malformed addresses fail closed. When an applicable
allow policy has conditions and none match, it denies the action instead of
falling back to the base role grant.

### Federated logout

Browser logout always revokes EnterpriseGlue sessions first. If the current
session came from a configured direct provider, the response can then continue
to the provider's standards-based logout endpoint. Provider discovery or
availability failure never restores the local session.

- OIDC uses the discovered `end_session_endpoint`, a signed state value, the
  client ID, and an optional canonical `postLogoutRedirectUrl` ending in
  `/login`. The provider-specific
  `POST /api/auth/providers/{providerId}/oidc/backchannel-logout` endpoint
  verifies the logout token's signature, issuer, audience, event, issue time,
  and `sid`/`sub` before targeted revocation.
- SAML requires `sloUrl`, a provider-specific `logoutCallbackUrl`, and
  `requestSigningPrivateKeyRef`. RP LogoutRequest and IdP response messages are
  signed and correlated. IdP-initiated HTTP-POST LogoutRequest messages must be
  XML-signed; unsigned Redirect messages are never accepted.

Provider subject and session identifiers are copied only from verified
ID-token/assertion evidence into indexed refresh-session lineage. This allows
one provider session or subject to be revoked without scanning unrelated
accounts or providers.

### Portal language and API values

The portal uses outcome-based language. JSON and REST interfaces retain stable
machine values:

| Portal wording | JSON/API value | Exact behavior |
| --- | --- | --- |
| **Users sign in through this provider** | `authenticationMode: "direct"` | The provider appears as a sign-in method. |
| **Managed by a verified host integration** | `authenticationMode: "claims_only"` | Non-login namespace reserved for a separately verified host/plugin integration. The 0.11 base application exposes no gateway-header or reverse-proxy claims-ingestion route, and the provider is not shown on the login page. |
| **Add and remove members to match the provider** | `syncMode: "authoritative"` | Provider-managed membership is added and removed to match fresh provider evidence. Other providers and manual membership are not changed. |
| **Add matching members only** | `syncMode: "additive"` | Matching membership is added; an upstream removal does not remove the existing membership. |
| **Block sign-in until the refresh succeeds** | `sync.incompleteEntitlements: "fail_closed"` | No session is issued when membership evidence is incomplete. |
| **Managed by configuration** | `ownershipMode: "config_locked"` | Fields and destructive actions are read-only in the portal and rejected again by mutation APIs. |
| **Configuration-linked** | `ownershipMode: "config_warn"` | A portal/API edit is allowed, records drift, and may be overwritten by the next bundle apply. |

**Preview membership changes** and **Check saved identities** never change
identity or access and never contact the provider. **Apply saved membership
data** calls `POST /api/identity/providers/{key}/replay-memberships` in
single/default scope or
`POST /api/t/{tenantSlug}/identity/providers/{key}/replay-memberships` in
pooled tenant scope; it uses
the most recently stored provider data, does not contact the provider, and
applies membership changes immediately. The portal requires a confirmation and
reports checked, added, removed, failed, and remaining-record counts.

**Disable provider** uses the corresponding root or
`/api/t/{tenantSlug}/identity/providers/{key}` `DELETE` path. In the current
data model this sets `isEnabled` to `false`; there is no separate archived
state. Sign-in through that provider stops and provider-managed memberships
are removed, while mappings, refresh history, manual access, and API-managed
access remain available for diagnosis or recovery.

In local OSS, the logged-out provider chooser reads the canonical
`tenant-default` providers first and then legacy platform-scoped provider rows
as a compatibility fallback, even when the browser uses `/t/default/login`.
In a tenant-aware deployment, the `/api/t/{tenantSlug}/auth/*` routes run the
pre-authentication tenant resolver before discovery or credential handling;
EnterpriseGlue never enumerates providers from other tenants. The signed
OIDC cookie-bound state and signed SAML RelayState record the selected provider
and tenant, so the callback cannot switch scope. Do not implement multi-tenant
login by sending `x-tenant-slug` to the global compatibility aliases.

In native pooled mode, the platform `/login` page instead uses the separate
organization-discovery contract. When Cloud account identity is enabled, it
also lists explicitly enabled global OIDC/SAML providers. Their start endpoint
accepts only the exact `/login` or `/cloud/onboarding` return path, bound into
signed provider state. After `/login` restores a verified Cloud account session,
the browser requests `/api/auth/my-tenants`. One active membership is switched
to a tenant-bound session automatically; multiple active memberships require a
user choice. The switch endpoint rechecks active membership server-side, and a
Cloud account with no active membership can proceed to organization onboarding
or request access from an administrator. A shared email domain is never used to
select one of several memberships.

A tenant administrator can DNS-verify a work-email domain under
`/api/t/{tenantSlug}/tenant/discovery-domains`.
`POST /api/auth/tenant-discovery` may then return one canonical tenant login
path, but it never returns providers, creates membership, or issues a session.
Zero and multiple matches use the same response. Membership selection requires
a short-lived single-use link sent to an existing account. This tenant lookup
must not be confused with provider `loginDomains`, which run only after the
tenant has already been resolved.
The same email-link fallback can find an existing account with a personal
email address; it does not create an account or bypass that tenant's login.

At most one provider can be preferred in each tenant scope. The service changes
the previous preferred row and the new preferred row in one TypeORM transaction,
while a database unique identity prevents concurrent writes from creating two
preferred providers. Existing duplicate rows are migrated deterministically;
all providers remain enabled and only the duplicate preferred flags are cleared.

### Login experience policy

In `single` mode, configure login behavior in **Platform Settings → Identity
Providers** or in the top-level `login` block of a `v1beta1` configuration
bundle. In `pooled` mode, configure it in **Tenant sign-in and identity** or
through `GET/PUT /api/t/{tenantSlug}/tenant/login-policy`. The bundle `login`
block does not manage a non-default pooled tenant's native login-policy row.
Login policy is independent from engine/project access authority and from
whether a provider row is portal- or configuration-managed.

| Setting | Value | Logged-out behavior |
| --- | --- | --- |
| Local password | `auto` | Show ordinary local credentials only when no direct provider is enabled. This preserves standalone installs and hides them after SSO is introduced. |
| Local password | `enabled` | Show local credentials alongside organization methods. Supports an ongoing mixed-login policy or a transition period. |
| Local password | `disabled` | Never accept ordinary local password login. Administrator recovery remains separate. |
| Provider selection | `auto_redirect_single` | Redirect only when local password is unavailable and exactly one redirect-capable provider is enabled. LDAP never auto-redirects. |
| Provider selection | `chooser` | Show all enabled methods in preferred/display order. |
| Provider selection | `progressive` | Ask for a work email, match only its domain to provider metadata, then redirect or narrow the chooser. The response never reveals whether an account exists. |

The portal labels for local password mode are **Automatic** (`auto`),
**Always available** (`enabled`), and **SSO only** (`disabled`). For provider
selection they are **Automatic redirect**, **Provider chooser**, and
**Work email first**. When a configuration bundle owns the login section,
update and apply that bundle rather than editing a read-only portal control.

#### Common login configurations

| Deployment policy | Local password | Provider selection | Provider setup |
| --- | --- | --- | --- |
| Local accounts only | `enabled` | `chooser` | No enabled direct SSO provider |
| Local accounts and Entra SSO | `enabled` | `chooser` | Enable the Entra OIDC provider; show the password form and Microsoft button |
| Mixed login with email first | `enabled` | `progressive` | Configure provider `loginDomains`; retain the method chooser and local-password alternative |
| SSO only with a method chooser | `disabled` | `chooser` | Enable at least one direct provider |
| SSO only with an automatic redirect | `disabled` | `auto_redirect_single` | Enable exactly one redirect-capable provider |

For a self-hosted installation that permits manually provisioned local accounts
alongside Entra users, set the manifest's `login` block (or `bundle.login` in
the API envelope) to:

<!-- enterpriseglue-config-schema: ConfigBundleLoginPolicySchema -->
```json
{
  "localPassword": "enabled",
  "providerSelection": "chooser"
}
```

Retain this policy for as long as mixed login is permitted. The `auto` value
is not a mixed-login default: introducing an enabled direct provider makes
ordinary password login unavailable. Enabling passwords also prevents a
single-provider automatic redirect from removing the user's choice.

#### Local account creation and access

Login policy does not create accounts, enable public registration, or assign
roles. For a local user, an authorized operator uses **Admin → Users** to
create the pending account and deliver an invitation; the person completes
onboarding and establishes their local password. Manual invitation delivery
is available when email delivery is unavailable. A configuration bundle does
not create arbitrary user passwords. An SSO- or SCIM-created account has no
local password merely because the password form is visible.

Assign platform and engine permissions separately. Login policy does not
change `engineMembershipAuthority` or `projectMembershipAuthority`:
`manual` and `transition_to_sso` allow authorized manual scoped-access
changes; `sso_managed` disables those mutations while preserving existing
grants. Configuration-owned records still follow their bundle ownership.
A reviewed bundle can grant a role to an existing user ID at an exact engine
scope. See [the common local configuration pattern](./common-configuration-use-case.md#45-give-local-users-platform-and-engine-access).

#### One account with local credentials and SSO

Separate local and SSO user populations need no account linking. If one person
must use both methods on the same account, establish the local credential and
use an approved linking path. Configure these controls in **Identity providers →
Membership**, inside the admin API's `configuration` object, or on each provider
in [identity-providers.json](../examples/identity-providers.json) alongside
`type`. For an update, omitted controls
retain their saved values. Providers created before these defaults without a
linking flag retain disabled linking.

| Provider control | Default on creation | Effect |
|---|---|---|
| `allowVerifiedEmailLinking` | `true` in single mode, always off in pooled mode | Links an eligible local password user to a new subject with the same verified email. Set `false` to block new automatic links. |
| `roleMappingMode` | `combine` | Adds mapped SSO memberships alongside existing access. Choose `existing_only` to authenticate without this provider's mapped grants. |

Use automatic linking only with a trusted directory that verifies ownership and
controls reassignment of email addresses. OIDC requires `email_verified=true`
for the actual `email` claim. A username or matching domain is insufficient.
SAML and LDAP rely on the configured, authoritative directory email attribute.
Keep linking off for providers whose users can edit that attribute freely.
The local account must have completed verification and password setup. Locked,
inactive, reset-required and platform administrator accounts are ineligible.
A linked local account retains its password subject to login policy. The link
transaction records `identity.provider.account_linked` with the provider and
user IDs, protocol and linking method. It omits email and raw claims.

Changing the policy on an enabled provider revokes its sessions and clears
its mapped memberships. With `combine`, the next successful sign-in reapplies
matching grants. Authoritative mappings remove their own stale grants and
additive mappings keep theirs. With `existing_only`, sign-in still refreshes
identity evidence but neither sign-in nor replay grants mapped memberships.
Manual, independent provisioning and other-provider grants remain intact.
This setting does not change who may edit project or engine assignments.

For tenant-scoped OIDC providers offered by **My Profile → Sign-in methods**,
the authenticated Connect flow supplies separate account-control evidence.
It is not offered for a platform-scoped provider in `single` mode. See
[existing-account linking](../concepts/authentication-and-authoritative-provisioning.md#existing-account-linking)
for scope and conflict rules.

Local password sessions have no verified MFA, including when the account is
linked to Entra. Entra's MFA policy applies when authenticating through Entra;
an EnterpriseGlue `requireMfa` action must deny a local-password session.
To require Entra MFA for every ordinary login, disable ordinary local passwords
and keep restricted administrator recovery separate. Existing account grants
can be used after either permitted login method, subject to authorization
policies; password login does not refresh Entra memberships. Removing an Entra
assignment does not revoke independent local credentials or manual grants.
Use account deactivation and session revocation for complete local offboarding.

With zero providers, `localPassword: auto` keeps the standalone form
available. With one provider, EnterpriseGlue can use a single primary action
or a policy-controlled redirect. With multiple providers it presents their
friendly names; raw provider keys and generated fixture identifiers are not
login labels. A failed login-method lookup fails closed with an actionable
error instead of guessing a local or SSO route.

The portal's **What users will see** panel resolves the saved provider rows
against the current policy and previews automatic redirect, work-email
discovery, provider chooser, local-password, and no-method states. It is a
presentation preview, not a connection test. Provider forms start without
premature error states, validate fields after interaction, and focus the first
invalid field after submission. Always run **Test connection** and then a
controlled sign-in before enabling
a provider.

The login page exposes password fields to browsers and password managers with
the standard `username` and `current-password` autocomplete purposes, permits
paste, and provides a password-reveal control. Redirect flows announce the
selected provider before navigation and provide a short opportunity to choose
another method. A returned or failed redirect suppresses immediate
auto-redirect so the user can select a recovery path instead of entering a
loop.

The public response contains only:

<!-- enterpriseglue-config-schema: PublicLoginMethodsResponseSchema -->
```json
{
  "localPassword": { "enabled": false },
  "providerSelection": "progressive",
  "autoRedirectProviderId": null,
  "providers": [
    {
      "id": "provider-record-id",
      "key": "identity.corporate-entra",
      "displayName": "Microsoft Entra ID",
      "organization": "Example Corporation",
      "protocol": "oidc",
      "loginMethod": "redirect",
      "preferred": true,
      "loginDomains": ["example.com"]
    }
  ],
  "configurationStatus": "ready"
}
```

It does not expose client secrets, issuer internals, directory credentials,
mapping rules, or account existence.

### Privacy-safe login experience metrics

`GET /metrics` exports process-local counters and elapsed-time aggregates:

- `enterpriseglue_login_experience_total{method,event}`
- `enterpriseglue_login_experience_duration_ms_sum{method,event}`
- `enterpriseglue_login_experience_duration_ms_count{method,event}`

Methods are the bounded values `local`, `recovery`, `oidc`, `saml`, and
`ldap`. Events are `selected`, `succeeded`, `failed`, and `redirect_failed`.
The metrics deliberately contain no user, email, domain, provider, tenant, IP,
request, or session label. Durations are capped at ten minutes. Use these
aggregates to detect redirect failures and unusually slow authentication
without turning the login page into an identity-tracking surface.

### Administrator recovery

When ordinary local login is disabled, the main login endpoint has no hidden
administrator exception. Recovery uses the separate, deliberately
non-advertised `/admin-recovery` page and
`POST /api/auth/recovery/login`. It accepts only an active local account with
a password and an active canonical Platform Administrator membership.
Verified-email linking does not replace that account's local authentication
method or password. Recovery-session issuance is serialized with canonical
administrator membership changes. Removing that membership closes new recovery
immediately. Recovery access and refresh tokens carry a recovery marker, and
both validation paths recheck the live canonical membership, so an open
recovery browser or API session fails on its next authenticated request or
refresh rather than retaining ordinary or administrator access. Removing a
manual administrator membership additionally advances the user's persisted
session version and revokes that user's stored refresh sessions. The person
must sign in again through an otherwise enabled ordinary/SSO method for any
remaining non-administrator access. Missing accounts, non-local accounts,
non-administrators, and wrong passwords all return the same generic credential
failure; detailed failure
reasons are available only in the sanitized audit trail. Monitor and audit use
of this route, test both new-login and open-session revocation before SSO
enforcement, and keep its URL in the operator runbook rather than on the
ordinary login page.

Unlinking a provider identity marks that provider/subject link and normalized
snapshot as unlinked, removes only memberships sourced from that provider,
and marks refresh sessions issued through that provider as revoked. To make
the access removal immediate, EnterpriseGlue also advances the user's global
session version, invalidating every access and refresh token already issued to
that user. Other provider links, local credentials, and manual access remain
intact as authorization sources, but the user must sign in again through one
of those still-valid methods before using them.
The unlinked subject fails closed. An administrator can use the provider's
**Resolve external identity conflict** action to explicitly unlink a confirmed
subject/account pair; that action is audited and cannot transfer the subject to
another account. Recovery then requires a fresh provider sign-in with a
verified email equal to the recorded provider email, and the provider's
**Automatically link accounts by verified email** setting must be enabled. Any different
email, unverified claim, disabled policy, or missing active local account stays
blocked.

Rollback is intentionally simple: use the recovery route, set ordinary local
login to `enabled` only when a reviewed rollback requires it, then disable or
correct the affected provider or mapping. Do not expose recovery by adding it
back to the normal login form.

For the broader provider-neutral identity and group-mapping model, see
[Configure Authorization, Identity, And Engines](./configure-authorization-and-engines.md).

## Configuration-Managed Identity Providers

Configuration bundles may define provider-neutral providers and entitlement
mappings using secret references only. Preview the bundle, verify every mapping
targets an existing internal group, and use secret preflight before apply. Role
access comes from that group's canonical assignments; provider-level default
roles are not the target access model.

This is currently a single/default-scope automation contract in OSS. In pooled
mode, use the tenant portal or `/api/t/{tenantSlug}/identity/providers` for a
non-default tenant. A bundle `tenantKey`, tenant assignment, or expected scope
does not select the request tenant, create a native tenant membership, or
configure that tenant's login policy.

### Fully headless SSO example

The EnterpriseGlue side of SSO needs no portal interaction. Keep the following
files in source control, make them a folder-style ZIP with `bundle.json` as
the manifest (or send the equivalent `{ "bundle", "files" }` envelope to the
Config Bundles API), then use the preview/diff/preflight/apply lifecycle in
[Deploy Authorization Configuration](./deploy-authorization-config.md).

This example grants a mapped upstream `enterpriseglue-operators` group a
minimal platform role. Replace that role assignment with your scoped engine,
Engine Set, runtime-resource, or project assignments as appropriate; the SSO
mapping itself stays platform-wide.

This example uses SSO-only, work-email-first login. For an integrated local
deployment with mixed login, SSO administrator access, and exact engine grants,
use [Local SSO, Administrator, and Engine Configuration](./common-configuration-use-case.md).

`bundle.json`:

<!-- enterpriseglue-config-schema: EnterpriseGlueConfigBundleSchema -->
```json
{
  "apiVersion": "enterpriseglue.ai/v1beta1",
  "kind": "EnterpriseGlueConfigBundle",
  "metadata": {
    "key": "bundle.corporate-sso",
    "owner": "identity-platform"
  },
  "tenantKey": "platform",
  "mode": "authoritative",
  "governance": {
    "engineMembershipAuthority": "sso_managed",
    "projectMembershipAuthority": "manual",
    "engineRegistrationPolicy": "manual_allowed",
    "projectEngineTargetPolicy": "manual_allowed",
    "runtimeAuthorizationAuthority": "enterpriseglue_authoritative",
    "governanceSettingsOwnership": "config_locked"
  },
  "login": {
    "localPassword": "disabled",
    "providerSelection": "progressive"
  },
  "imports": [
    "./roles.json",
    "./groups.json",
    "./assignments.json",
    "./identity-providers.json",
    "./identity-mappings.json"
  ]
}
```

`roles.json` and `groups.json`:

<!-- enterpriseglue-config-schema: ConfigRolesFileSchema -->
```json
{
  "roles": [
    {
      "key": "custom.platform.identity-operator",
      "name": "Identity Operator",
      "scope": "platform",
      "permissions": ["platform:authz:check"]
    }
  ]
}
```

<!-- enterpriseglue-config-schema: ConfigGroupsFileSchema -->
```json
{
  "groups": [
    {
      "key": "group.identity-operators",
      "name": "Identity operators"
    }
  ]
}
```

`assignments.json`:

<!-- enterpriseglue-config-schema: ConfigAssignmentsFileSchema -->
```json
{
  "assignments": [
    {
      "key": "assignment.platform.identity-operators",
      "principal": { "type": "group", "key": "group.identity-operators" },
      "roleKey": "custom.platform.identity-operator",
      "scope": { "type": "platform" }
    }
  ]
}
```

`identity-providers.json`:

<!-- enterpriseglue-config-schema: ConfigIdentityProvidersFileSchema -->
```json
{
  "identityProviders": [
    {
      "key": "identity.corporate-oidc",
      "displayName": "Microsoft Entra ID",
      "organization": "Example Corporation",
      "displayOrder": 10,
      "preferred": true,
      "loginDomains": ["example.com"],
      "type": "oidc",
      "enabled": true,
      "authenticationMode": "direct",
      "directoryTenantId": "corporate-directory",
      "allowVerifiedEmailLinking": true,
      "roleMappingMode": "combine",
      "authorizationAttributeKeys": ["department"],
      "sync": {
        "triggers": ["login", "manual"],
        "requiredForLogin": true,
        "incompleteEntitlements": "fail_closed",
        "connectorCapability": "claim_only",
        "scheduled": false
      },
      "oidc": {
        "issuerUrl": "https://login.example.test/tenant/v2.0",
        "clientId": "enterpriseglue-web",
        "clientSecretRef": "env://CORPORATE_OIDC_CLIENT_SECRET",
        "callbackUrl": "https://enterpriseglue.example.test/api/auth/identity/callback",
        "scopes": ["openid", "profile", "email"],
        "groupClaim": "groups",
        "expectedAudience": "enterpriseglue-web",
        "requestedAcrValues": ["urn:example:mfa"],
        "mfaAmrValues": ["mfa", "otp", "fido"],
        "mfaAcrValues": ["urn:example:mfa"],
        "postLogoutRedirectUrl": "https://enterpriseglue.example.test/login"
      },
      "ownershipMode": "config_locked"
    }
  ]
}
```

The equivalent fully headless SAML provider file is shown below. The expected
IdP entity ID is separate from EnterpriseGlue's service-provider entity ID and
is pinned during assertion validation. `signingCertificateRef` contains only a
secret reference. The optional metadata URL is a bounded reachability check;
runtime sign-in independently enforces issuer, request correlation, audience,
recipient, and signature trust.

For SAML HTTP POST sign-in, the provider API accepts the optional boolean
`configuration.requireSignedResponse`. Bundles use `saml.requireSignedResponse`.
Omitting the field or setting it to `true` requires signatures on both the
response and assertion. Set it to `false` only for a provider that signs the
assertion alone. A present response signature must still verify. An unsigned
envelope cannot authenticate any data outside the signed assertion.

The callback verifies the assertion against the configured certificate and
checks the issuer, audience, validity interval, recipient and request ID.
For unsigned responses, the signed bearer confirmation must include the
expected recipient, request ID and expiry together. Browser binding and
replay checks still apply. The setting has no effect on logout or direct LDAP.
Changing the policy on an enabled provider invalidates linked sessions and
removes provider-derived memberships until sign-in reconciles them again.
Test with the target IdP before enforcing SSO-only access.

The authenticated provider API uses `POST /api/identity/providers` (201) and
`PUT /api/identity/providers/{key}` (200) outside pooled mode. Tenant requests
use `/api/t/{tenantSlug}/identity/providers` or the compatibility prefix
`/t/{tenantSlug}/api/identity/providers`, with the same key suffix for PUT.
Writes require `platform.sso.providers.manage` or `tenant.sso.providers.manage`
in the resolved scope. GET on either resource requires the corresponding
read permission. The returned record stores the setting in `configurationJson`.
When replacing `configuration`, send the full protocol configuration.
Non-boolean values return 400, unauthenticated or unauthorized requests
return 401 or 403, and unknown keys on update return 404. Keep provider
records out of shared caches. SAML callback redirects use `Cache-Control: no-store`.

<!-- enterpriseglue-config-schema: ConfigIdentityProvidersFileSchema -->
```json
{
  "identityProviders": [
    {
      "key": "identity.corporate-saml",
      "displayName": "Corporate SAML",
      "organization": "Example Corporation",
      "displayOrder": 10,
      "preferred": true,
      "loginDomains": ["example.com"],
      "type": "saml",
      "enabled": true,
      "authenticationMode": "direct",
      "allowVerifiedEmailLinking": false,
      "sync": {
        "triggers": ["login", "manual"],
        "requiredForLogin": true,
        "incompleteEntitlements": "fail_closed",
        "connectorCapability": "claim_only",
        "scheduled": false
      },
      "saml": {
        "entityId": "https://enterpriseglue.example.test/saml",
        "idpEntityId": "https://idp.example.test/saml",
        "callbackUrl": "https://enterpriseglue.example.test/api/auth/providers/saml/callback",
        "ssoUrl": "https://idp.example.test/sso",
        "metadataUrl": "https://idp.example.test/metadata.xml",
        "nameIdAttribute": "nameID",
        "emailAttribute": "email",
        "groupAttribute": "groups",
        "signingCertificateRef": "env://CORPORATE_SAML_SIGNING_CERT",
        "signatureAlgorithm": "sha256",
        "requireSignedResponse": true,
        "requestedAuthnContext": ["urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken"],
        "mfaAuthnContextValues": ["urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken"],
        "sloUrl": "https://idp.example.test/slo",
        "logoutCallbackUrl": "https://enterpriseglue.example.test/api/auth/identity/identity.corporate-saml/saml/logout",
        "requestSigningPrivateKeyRef": "env://ENTERPRISEGLUE_SAML_SP_PRIVATE_KEY",
        "requestSigningCertificateRef": "env://ENTERPRISEGLUE_SAML_SP_CERTIFICATE"
      },
      "ownershipMode": "config_locked"
    }
  ]
}
```

The equivalent direct LDAP file requires LDAPS, a bind-password reference, a
stable immutable subject attribute, and an explicit group membership model.
Scheduled reconciliation is additional coverage for users who have not signed
in; every LDAP sign-in still performs mandatory fresh reconciliation first.

<!-- enterpriseglue-config-schema: ConfigIdentityProvidersFileSchema -->
```json
{
  "identityProviders": [
    {
      "key": "identity.corporate-ldap",
      "displayName": "Corporate directory",
      "organization": "Example Corporation",
      "displayOrder": 10,
      "preferred": false,
      "loginDomains": ["example.com"],
      "type": "ldap",
      "enabled": true,
      "authenticationMode": "direct",
      "allowVerifiedEmailLinking": false,
      "sync": {
        "triggers": ["login", "manual", "scheduled"],
        "requiredForLogin": true,
        "incompleteEntitlements": "fail_closed",
        "connectorCapability": "ldap_directory",
        "scheduled": true,
        "intervalSeconds": 300
      },
      "ldap": {
        "url": "ldaps://directory.example.test:636",
        "bindDn": "cn=enterpriseglue,ou=services,dc=example,dc=test",
        "bindPasswordRef": "env://CORPORATE_LDAP_BIND_PASSWORD",
        "userBaseDn": "ou=people,dc=example,dc=test",
        "userSearchFilter": "(&(mail={username})(employeeType=active))",
        "userEnumerationFilter": "(&(objectClass=person)(employeeType=active))",
        "pageSize": 200,
        "subjectAttribute": "entryUUID",
        "emailAttribute": "mail",
        "groupBaseDn": "ou=groups,dc=example,dc=test",
        "groupIdAttribute": "entryUUID",
        "membershipMode": "group_search",
        "nestedGroups": true,
        "tlsTrustRef": "env://CORPORATE_LDAP_CA"
      },
      "ownershipMode": "config_locked"
    }
  ]
}
```

`identity-mappings.json`:

<!-- enterpriseglue-config-schema: ConfigIdentityMappingsFileSchema -->
```json
{
  "identityMappings": [
    {
      "key": "mapping.corporate-operators",
      "providerKey": "identity.corporate-oidc",
      "source": {
        "type": "group",
        "externalId": "enterpriseglue-operators",
        "operator": "exact"
      },
      "targetGroupKey": "group.identity-operators",
      "syncMode": "authoritative",
      "ownershipMode": "config_locked"
    }
  ]
}
```

Every supported provider option is available in the single/default-scope
configuration bundle and in both the root compatibility provider API and the
tenant-scoped provider API: OIDC supports `groupClaim`, assurance values, RP/back-channel
logout, and an optional `expectedAudience` confirmation that must equal
`clientId`; SAML supports metadata by URL or secret reference, assurance
contexts, signed single logout, and certificate/signature settings; LDAP
supports immutable subject/email attributes, nested groups, paging, and an
optional TLS trust reference. The external IdP client, redirect-URI trust, and
upstream group membership are still configured at the IdP—usually through that
provider's own IaC—not in EnterpriseGlue's bundle.

For OIDC and SAML, **Test connection** proves only that bounded, allowlisted
provider metadata is reachable and structurally usable. It does not validate
the OIDC client secret, callback registration, token exchange, or the complete
SAML trust pair. A controlled sign-in is the required end-to-end proof before
switching to SSO-only access. The LDAP action performs a bounded LDAPS bind and
directory enumeration; it still does not replace a controlled user sign-in.

`sync.incompleteEntitlements` has one supported value: `fail_closed`. If fresh
provider evidence cannot be normalized and reconciled, EnterpriseGlue does not
issue a session. The API, JSON schema, and portal do not offer a stale-access
fallback.

For CI, supply `CORPORATE_OIDC_CLIENT_SECRET` through the configured secret
provider, run secret preflight, then apply the exact preview hash. Never put
the value itself in JSON or commit it to the repository.

### Troubleshoot direct provider setup

| Symptom | Check | Safe recovery |
| --- | --- | --- |
| Provider create/test reports that a host is not permitted | Confirm every configured and discovery-derived host is reviewed and present in `EG_IDENTITY_PROVIDER_ALLOWED_HOSTS`. Private endpoints require an exact entry plus the private-host opt-in. | Correct the allowlist and restart; do not disable the production policy. |
| OIDC discovery or callback fails | Confirm issuer equality, canonical callback origin/path, provider-bound cookie state, PKCE, nonce, and the IdP redirect registration. | Keep local login policy unchanged, correct the provider, then retry a controlled sign-in. |
| SAML metadata is reachable but sign-in fails | Metadata reachability is not a trust match. Confirm `idpEntityId`, signing certificate reference, canonical callback, audience/recipient, and that the response contains the issued `InResponseTo` value. | Correct the IdP/SP trust pair; do not accept unsolicited assertions or remove issuer pinning. |
| Logout ends locally but not at the IdP | Confirm OIDC discovery publishes `end_session_endpoint`, or confirm SAML SLO/callback URLs and the SP request-signing key reference. | Keep the local revocation, repair the provider configuration, and test logout again; never weaken signature or correlation checks. |
| A require-MFA policy denies a valid SSO user | Compare the verified token/assertion AMR, ACR, or AuthnContext with the configured accepted values. | Correct provider claim issuance or the exact allowlist; do not trust a browser-supplied MFA flag. |
| LDAP test exceeds an identity, group, or aggregate budget | Compare the directory population, group nesting, and filters with `EG_LDAP_RECONCILIATION_IDENTITY_LIMIT`, `EG_LDAP_RECONCILIATION_GROUP_QUERY_LIMIT`, `EG_LDAP_RECONCILIATION_GROUP_RESULT_LIMIT`, and the per-identity `EG_LDAP_GROUP_SEARCH_*` limits. | Narrow the authoritative filters or deliberately raise a bounded limit; the failed run applies no absence-based removals. |
| Sign-in fails during membership refresh | Inspect the sanitized sync-run events and mapping configuration. Mandatory reconciliation is fail closed for every direct provider. | Fix the provider/mapping evidence and sign in again; stale membership is never used to issue a new session. |
| SSO policy prevents administrator access | Use the separate `/admin-recovery` route with the active canonical local platform administrator. | Disable or correct only the affected provider/mapping, verify recovery and controlled sign-in, then re-enable enforcement. |

In this example, an administrator can still view existing engine members and
their source lineage, but cannot add, edit, or remove engine access through the
normal member or generic assignment UI/API. New engine access must come from an
identity mapping to a group assignment. Project collaboration stays manual.
The settings themselves are bundle-owned and therefore read-only in Platform
Settings. Use `transition_to_sso` before cutover if manual engine grants need
cleanup; switching to `sso_managed` preserves and freezes remaining manual
rows rather than deleting them.

The mapping wizard creates mapping-derived access atomically. For an existing
mapping, the dedicated `POST /api/identity/mappings/{id}/access` endpoint adds
the selected group role with `source = "sso"` and mapping lineage. It is the
supported portal/API path while engine access is SSO-managed; the generic
manual role-assignment endpoint remains intentionally blocked. A deployment
that deliberately makes project access SSO-managed should declare the
mapping's target-group project assignment in the managed configuration bundle.

Identity mappings support the same explicit ownership modes as other
configuration-managed access objects. `config_locked` (the default) prevents
local changes. `config_warn` permits a local edit of the mapping and marks it
as `drifted`; the next reviewed bundle apply restores the mapping declared in
the bundle. Local deletion remains unavailable for both modes: disable or edit
a `config_warn` mapping for a temporary change, or remove it from the bundle
for an authoritative removal. The Identity Mappings page shows **Managed by
configuration** or **Configuration-linked** accordingly. For `config_locked` providers and
mappings, the row action is **View configuration**, not **Edit**. The modal
keeps bundle-owned fields read-only, explains the owning source, and leaves
non-mutating diagnostics such as connection tests, sample-claims previews, and
saved identity previews available. Grant, delete, and disable actions remain
visibly unavailable and are still rejected by the backend if called directly.

When startup apply changes identity mappings, EnterpriseGlue drains the stored
identity snapshots affected by that apply before `/ready` opens. The drain is
bounded to 100 pages of 500 identities. Failure, cancellation, deferred retry,
or budget exhaustion keeps readiness closed with a generic
`identity_reconciliation_failed` issue code. Live directory synchronization and
unrelated API applies continue to use their background workers.

Provider credentials must remain in the configured environment or file secret
provider. They are not copied into bundle JSON, health responses, logs, metrics,
or apply receipts.

### Microsoft Entra ID

For Entra OIDC, use a tenant-specific issuer URL in the form
`https://login.microsoftonline.com/<tenant-id>/v2.0`, set
`directoryTenantId`. If `expectedAudience` is present, set it to the same Entra
app registration client ID as `clientId`; it cannot replace the client
audience. When an ID token contains `tid`, EnterpriseGlue requires it to
equal `directoryTenantId` before it writes an external identity or any mapped
membership. Map immutable Entra group object IDs or app-role values—never display
names. Prefer app roles for business personas because group-overage markers can
leave group claims incomplete; EnterpriseGlue rejects `hasgroups`,
`_claim_names`, and `_claim_sources` fail closed instead of treating them as an
empty group set.

For a global, multi-organization signup provider, use the exact issuer
`https://login.microsoftonline.com/organizations/v2.0` and omit
`directoryTenantId`. EnterpriseGlue accepts only the corresponding Entra
discovery issuer template, requires a UUID `tid` claim, reconstructs the exact
tenant-specific issuer from that claim, and verifies the token signature,
issuer, and client audience before persisting the external identity. Do not use
`common` for this path; global signup is for Microsoft work or school accounts,
not personal Microsoft accounts.

The OIDC `groups` claim is configured at the identity provider. Do not add a
non-standard `groups` OAuth scope unless that provider explicitly requires it;
the portable default remains `openid`, `profile`, and `email`. The local
Entra-compatible and optional real-tenant rehearsals are documented in
[Identity Protocol Rehearsal and LDAP Test Harness](./ldap-protocol-test-harness.md).
An Entra group or app-role change takes effect on the user's next successful
sign-in, when its fresh token claims complete the mandatory reconciliation.

### Sign in with Apple

For a web tenant, first configure Sign in with Apple in the Apple Developer
account: enable a primary App ID, associate a Services ID with that primary app,
register the web domain and exact HTTPS return URL, then create a Sign in with
Apple key. Use the Services ID as `clientId`; do not prefix it with the Team ID.
Apple documents this setup in
[Configuring your environment for Sign in with Apple](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple).

Configure the provider as direct OIDC with these Apple-specific fields:

<!-- enterpriseglue-config-schema: ConfigIdentityProviderSchema -->
```json
{
  "key": "identity.apple",
  "displayName": "Apple",
  "type": "oidc",
  "enabled": true,
  "authenticationMode": "direct",
  "sync": {
    "triggers": ["login"],
    "requiredForLogin": true,
    "incompleteEntitlements": "fail_closed",
    "connectorCapability": "claim_only",
    "scheduled": false
  },
  "oidc": {
    "issuerUrl": "https://appleid.apple.com",
    "clientId": "com.example.enterpriseglue.web",
    "clientAuthentication": "apple_private_key_jwt",
    "appleTeamId": "TEAMID1234",
    "appleKeyId": "KEYID12345",
    "applePrivateKeyRef": "ref:tenant-secret://v1/example-tenant/oidc.apple_private_key/example-key",
    "callbackUrl": "https://app.example.com/api/t/example/auth/identity/callback",
    "scopes": ["name", "email"]
  }
}
```

Upload the downloaded `.p8` value through the tenant provider-secret API or the
portal's write-only Apple key field. Never place it in provider JSON, a config
bundle, source control, logs, or support messages. EnterpriseGlue resolves it
only during token exchange and creates a five-minute ES256 client-secret JWT
with the configured Team ID, Key ID, and Services ID.

Apple requires `response_mode=form_post` whenever `name` or `email` is
requested. EnterpriseGlue therefore accepts the callback as bounded
`application/x-www-form-urlencoded` data and uses `SameSite=None; Secure` for
the short-lived state cookies. Apple does not advertise PKCE in this web token
exchange, so this profile relies on the signed state, initiating-browser cookie,
nonce, one-time authorization code, and Apple client authentication. Generic
OIDC providers continue to use PKCE. See Apple's
[authorization request](https://developer.apple.com/documentation/signinwithapplerestapi/request-an-authorization-to-the-sign-in-with-apple-server.)
and [token validation](https://developer.apple.com/documentation/signinwithapplerestapi/generate-and-validate-tokens)
contracts for the provider-side requirements.

Apple may relay a private address ending in `privaterelay.appleid.com`; treat the
verified Apple subject as the durable external identity. The user's name is
available only on the first authorization. EnterpriseGlue accepts it only when
the callback email matches the verified ID-token email, normalizes and bounds
the name fields, and uses them only as profile data, never as authorization input.
Apple does not publish an OIDC end-session endpoint, so EnterpriseGlue logout
still revokes the local session and ends without a provider redirect.

### Authoritative SCIM provisioning

OIDC and SAML sign users in; they do not provide background account lifecycle.
For create, update, suspension, reactivation, and group synchronization,
configure the independent SCIM directory described in
[Configure SCIM provisioning](./configure-scim-provisioning.md). Associate it
with this provider key so an already verified provider identity can be reused
safely and SCIM groups can reuse explicit exact Identity mappings. SCIM never
becomes an authentication method and never grants a product role implicitly.

## Email (Optional)
- Seed the default email configuration with `EMAIL_*` variables on first deploy so verification/reset flows work out of the box.

## Notes
- Ensure redirect URIs use production domains outside local development.
- Rotate secrets if any credentials are exposed.
