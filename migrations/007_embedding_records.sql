CREATE TABLE embedding_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    chunk_id UUID NOT NULL
        REFERENCES chunks(id)
        ON DELETE CASCADE,

    embedding_model TEXT NOT NULL,

    embedding_dimensions INTEGER NOT NULL
        CHECK (embedding_dimensions = 8),

    vector vector(8) NOT NULL,

    source_text_sha256 TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (
        chunk_id,
        embedding_model
    )
);

CREATE INDEX embedding_records_model_idx
ON embedding_records (
    embedding_model
);
