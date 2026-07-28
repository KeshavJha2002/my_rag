# PDF Extraction Failure Modes

## Ownership

The original PDF object belongs to object storage. Extracted page text belongs to the ingestion plane and is stored as derived PostgreSQL data in `parsed_pages`.

## Important Boundaries

- The handler reads object storage outside a database transaction.
- The handler parses PDF bytes outside a database transaction.
- The handler persists derived pages in one short transaction.
- The worker marks the ingestion job completed only after the handler returns successfully.

## Expected Failures

- Missing `document_versions` row: handler throws and the job is retried or dead-lettered by queue policy.
- Missing object: `ObjectNotFoundError` propagates to the worker failure path.
- Invalid PDF: `PdfParseError` propagates to the worker failure path.
- Process crash before persistence: no parsed-page rows are written.
- Process crash during persistence: PostgreSQL rolls back the delete/insert/update transaction.

## Idempotency

Retries are safe because parsed pages are replaced for the document version inside one transaction. The unique key on `(document_version_id, page_number)` prevents duplicate page rows.

## Remaining Risks

- No maximum PDF byte limit yet.
- No OCR for scanned PDFs yet.
- No encrypted-PDF handling policy yet.
- No integration check yet that runs extraction against SeaweedFS and PostgreSQL.
