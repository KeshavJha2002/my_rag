# Object Store Failure Modes

## Missing Object

The S3 adapter maps missing-object responses to `ObjectNotFoundError`.

Expected API behavior: document registration returns `404`.

## Missing Health Bucket

`checkHealth` uses `HeadBucket` against the configured health bucket.

Expected API behavior: readiness should fail once object-store readiness is added to health checks.

## Gateway Unavailable

If the SeaweedFS S3 gateway is down, AWS SDK commands fail before object metadata is available.

Expected API behavior: registration returns an internal error until a retry/error-classification layer is introduced.

## Metadata Ambiguity

S3 `ContentType`, `ETag`, `VersionId`, and `LastModified` may be absent depending on gateway behavior and object versioning.

Current behavior: optional metadata remains optional except `ContentLength`, which defaults to `0` if absent.

## Slow Test Startup

AWS SDK imports increase registry test startup time.

Current response: registry tests use a 15 second timeout instead of Vitest's default 5 second timeout.
