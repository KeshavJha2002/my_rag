CREATE TABLE chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    document_version_id UUID NOT NULL
        REFERENCES document_versions(id)
        ON DELETE CASCADE,

    chunk_index INTEGER NOT NULL
        CHECK (chunk_index >= 0),

    chunker_version TEXT NOT NULL,

    start_page INTEGER NOT NULL
        CHECK (start_page >= 1),

    end_page INTEGER NOT NULL
        CHECK (end_page >= start_page),

    text_content TEXT NOT NULL,
    text_sha256 TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (
        document_version_id,
        chunk_index
    )
);

CREATE INDEX chunks_document_version_idx
ON chunks (
    document_version_id,
    chunk_index
);
