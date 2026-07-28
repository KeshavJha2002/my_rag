# Document Registration Failure Modes

## Missing Dependency

If the API starts without an injected registry database or object store, `POST /v1/documents` returns `503`.

This can happen before the real SeaweedFS S3 adapter is wired.

## Invalid Request

Malformed UUIDs, missing fields, invalid classification values, or empty object identifiers return `400`.

The route validates request bodies with Zod before calling the service layer.

## Missing Object

If `headObject` reports that the object does not exist, the route returns `404`.

The API does not create object-storage data.

The S3 adapter maps AWS SDK missing-object errors such as `NoSuchKey` to `ObjectNotFoundError`.

## Unsupported Media Type

If the object exists but its content type is not `application/pdf`, the route returns `415`.

Current policy is strict and may later need a controlled PDF sniffing step.

## Duplicate Logical Document

If `(tenant_id, logical_name)` already exists, registration returns `409`.

The database unique constraint owns this invariant.

## Partial Write Risk

Document row, document version, ingestion job, and audit event are created in one transaction. If any of those writes fail, the transaction rolls back.

Object-store metadata lookup happens before the transaction, so the database does not hold locks while waiting on object storage.
