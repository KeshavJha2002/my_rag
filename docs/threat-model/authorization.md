# Authorization Threat Model

## Current Boundary

The current development API key is an authentication placeholder. It maps one shared secret to one configured tenant and actor.

It does not provide:

- per-user identity
- role membership
- group membership
- token expiry or rotation
- document-level ACLs
- audit-grade proof of the human or service account behind a request

The current retrieval query is tenant-scoped and classification-filtered, which is useful but not a complete production authorization model.

## Assets

- original PDFs in object storage
- parsed page text
- chunks
- embedding records
- retrieval scores
- prompts
- streamed query events
- generated answers and citations
- audit events and traces

All derived data inherits the sensitivity of the original document.

## Main Threat

The highest-risk failure is retrieving unauthorized chunks and filtering them after ranking.

That pattern can leak information through:

- result scores
- result counts
- latency differences
- logs and traces
- prompts sent to a model provider
- server-sent events emitted before filtering
- generated answers that cite or summarize unauthorized context

## Required Invariants

- callers do not provide their own tenant ID, actor ID, roles, groups, or ACL scope in request bodies
- authorization scope is derived from authenticated credentials
- document ACL metadata is stored with document metadata or document-version metadata
- retrieval SQL joins the ACL metadata needed for the caller scope
- tenant, ACL, and classification predicates are applied in `WHERE`
- vector distance ordering and `LIMIT` happen only after authorization predicates
- context construction and generation receive only authorized chunks
- denial should not reveal whether an out-of-scope document exists

## First Minimal ACL Shape

The first implementation should stay small:

- tenant scope from authentication
- document-level visibility metadata
- optional allowed subject IDs
- optional allowed group IDs
- classification ceiling from authorization context

This is enough to teach the retrieval boundary without introducing a policy engine.

## Deferred Work

- external identity provider integration
- token rotation and expiry
- role hierarchy
- group sync
- policy-engine integration
- row-level security evaluation
- separate service-account scopes
- administrative override auditing
