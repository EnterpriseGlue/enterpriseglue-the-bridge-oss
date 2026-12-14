---
doc_class: technical
audience: [operator, developer, maintainer]
publication: github
lifecycle: as-built
---

# Deployment-owned account entry

The standalone host supports configured identity providers and administrator setup. It makes no managed account discovery request without a trusted account contribution. Keep deployment branding, guide labels, commercial destinations and notification copy in the deployment repository.

## Integration order

1. Supply one required system frontend module with a pinned integrity hash and an optional `AccountEntryV1` contribution. The loader validates and freezes the data before rendering. An optional module or a second contribution cannot claim account entry. Paths must be distinct internal routes. Only the registered destination shapes can be carried across sign-in.
2. Set `EG_ACCOUNT_MESSAGES_V1` on each notification producer. Use the strict JSON contract in `packages/shared/src/services/email/account-messages.ts`. Supply plain text and relative routes. Use `{minutes}` in confirmation text and `{name}` or `{email}` for recipient-specific details. Keep secrets out of the catalogue. The server validates recipients and owns the origin, action and expiry. Check delivery before enabling organization requests.
3. Enable managed identity only on the intended account deployment. Check anonymous access, a signed-in account without membership and a member with two organizations. Revert to the preceding compatible module, message catalogue and host together if these checks fail.

## Identity guarantees

An account session can read guides without a tenant. Organization access and operator decisions still require independent server authorization. Linking an additional global OIDC method requires an explicit same-origin POST to `/api/auth/me/identity-providers/:providerId/link` with `{"confirm":true}`, CSRF protection and a login within five minutes. Refresh does not restart this interval. Callback checks bind the identity to the initiating session. An email match alone never links a provider.

Use `/login` or `/documentation/access` for new provider starts. Keep the historical destination enum readable for signed flows. Run `node scripts/check-managed-boundary.mjs --built` after building the host packages. The guard checks known deployment markers and the public documentation handoff. Review new contracts for product policy as well.
