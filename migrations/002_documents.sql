CREATE TABLE documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    tenant_id UUID NOT NULL,
    logical_name TEXT NOT NULL,

    classification TEXT NOT NULL CHECK (
        classification IN (
            'public',
            'internal',
            'confidential',
            'restricted'
        )
    ),

    current_version_id UUID,

    created_by UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (tenant_id, logical_name)
);

CREATE TABLE document_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    document_id UUID NOT NULL
        REFERENCES documents(id)
        ON DELETE CASCADE,

    bucket TEXT NOT NULL,
    object_key TEXT NOT NULL,
    object_version TEXT,

    etag TEXT,
    content_sha256 TEXT,

    size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
    mime_type TEXT NOT NULL,

    status TEXT NOT NULL CHECK (
        status IN (
            'registered',
            'queued',
            'extracting',
            'chunking',
            'embedding',
            'indexed',
            'failed',
            'deleted'
        )
    ),

    parser_version TEXT,
    chunker_version TEXT,
    embedding_model TEXT,
    embedding_dimensions INTEGER,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (
        bucket,
        object_key,
        object_version
    )
);

ALTER TABLE documents
ADD CONSTRAINT documents_current_version_fk
FOREIGN KEY (current_version_id)
REFERENCES document_versions(id);