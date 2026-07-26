CREATE TABLE parsed_pages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    document_version_id UUID NOT NULL
        REFERENCES document_versions(id)
        ON DELETE CASCADE,

    page_number INTEGER NOT NULL
        CHECK (page_number >= 1),

    parser_version TEXT NOT NULL,
    text_content TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (
        document_version_id,
        page_number
    )
);

CREATE INDEX parsed_pages_document_version_idx
ON parsed_pages (
    document_version_id,
    page_number
);
