CREATE TABLE ingestion_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    document_version_id UUID NOT NULL
        REFERENCES document_versions(id)
        ON DELETE CASCADE,

    job_type TEXT NOT NULL CHECK (
        job_type IN (
            'extract_pdf',
            'chunk_document',
            'embed_chunks',
            'delete_document'
        )
    ),

    status TEXT NOT NULL CHECK (
        status IN (
            'pending',
            'running',
            'completed',
            'failed',
            'dead_lettered'
        )
    ),

    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (attempts >= 0),

    available_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    locked_by TEXT,
    locked_at TIMESTAMPTZ,

    idempotency_key TEXT NOT NULL UNIQUE,

    last_error_code TEXT,
    last_error_message TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX ingestion_jobs_polling_idx
ON ingestion_jobs (
    status,
    available_at,
    created_at
)
WHERE status = 'pending';