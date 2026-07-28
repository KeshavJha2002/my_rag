# Reconciliation Failure Modes

## Partial Object-Store Scan

A worker can crash after listing some object pages but before completing the configured bucket/prefix scan.

Expected behavior:

- the `reconciliation_runs` row remains `failed` or stale `running`
- completed page transactions remain valid
- rerunning reconciliation is safe because object observations and ingestion jobs use stable idempotency keys
- no database transaction is held while waiting on object-store pagination

## Concurrent Reconciliation Runs

Two workers can try to reconcile the same scope.

Expected behavior:

- run ownership should be claimed in PostgreSQL before processing
- only one active run should own a given bucket/prefix scope unless the implementation explicitly shards that scope
- stale run recovery should require a lease timeout before another worker takes over

## Object Changes During Scan

An object can be written, overwritten, or deleted while the worker is paginating through the bucket.

Expected behavior:

- the current baseline treats reconciliation as eventually consistent
- changed metadata should create a new version or re-ingestion job only when the observed identity differs from the latest registered identity
- a later run should converge once the object store stops changing

## Weak Or Missing Object Metadata

S3-compatible gateways may omit `VersionId`, have weak `ETag` semantics, or expose coarse `LastModified` resolution.

Expected behavior:

- comparison should prefer version ID when available
- comparison should include size and ETag when available
- missing metadata should be recorded as ambiguity instead of silently proving equality
- ambiguous changed/deleted decisions should be auditable

## Discovered Object Without Authorization Metadata

An object may exist in the central bucket with no tenant, classification, owner, or ACL metadata.

Expected behavior:

- the object should not become queryable by default
- the worker can record discovery, but automatic registration requires an explicit policy for tenant and classification assignment
- audit events should distinguish system discovery from operator registration

## Deleted Object

A registered object may disappear from the object-store listing.

Expected behavior:

- the first implementation should not immediately delete derived `parsed_pages`, `chunks`, or `embedding_records`
- deletion should create metadata state or audit observations first
- cleanup policy should be explicit, reversible at first, and tested separately

## Duplicate Ingestion Jobs

The same changed object can be observed by repeated or retried reconciliation runs.

Expected behavior:

- ingestion job creation must use a stable idempotency key
- the key should include bucket, key, observed object identity, document version, and intended ingestion stage
- retries should converge on one pending/running/completed job for the same intended work

## Secret Or Metadata Leakage

Object keys, metadata, and error messages may contain sensitive information.

Expected behavior:

- reconciliation logs should avoid dumping full provider errors
- authorization headers and object-store credentials must never be logged
- run error summaries should be sanitized before persisting in `reconciliation_runs`
