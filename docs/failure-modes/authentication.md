# Authentication Failure Modes

## Missing Bearer Token

Registry write routes return `401` when credentials are missing or invalid.

Current behavior is intentionally simple: `Authorization: Bearer <api key>` must match the configured development API key.

## Body-Supplied Identity

The document-registration route no longer accepts `tenantId` or `createdBy` as body fields.

Expected behavior: tenant and actor identity come from the authentication layer.

## Dependency Not Wired

If the route is registered without an authenticator dependency, registry writes return `503`.

This protects tests and partial local setups from accidentally treating unauthenticated requests as valid.

## Production Gap

The development API key proves only that the caller knows a shared secret.

It does not provide roles, per-operator identities, token rotation, tenant membership, expiry, or audit-grade identity proof.

It also does not provide document-level authorization. The current query path derives tenant scope from authentication and retrieval filters by tenant, but there is no ACL metadata that can distinguish two users inside the same tenant.

## Retrieval Authorization Boundary

Authorization must be enforced before vector ranking.

Unsafe pattern:

- search all tenant vectors
- take top-k
- remove unauthorized documents in application code

Why this fails:

- unauthorized candidates can affect scores, result counts, latency, traces, and logs
- `LIMIT` can be consumed by inaccessible rows, hiding accessible results
- prompt construction or streaming can accidentally receive unauthorized chunks if a later filter is missed

Expected production behavior:

- authenticate the caller
- derive tenant, actor, roles, groups, and classification ceiling server-side
- join document ACL metadata in retrieval SQL
- apply tenant and ACL predicates in `WHERE`
- rank and limit only authorized candidates
