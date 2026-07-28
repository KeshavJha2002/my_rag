CREATE TABLE document_acl_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    tenant_id UUID NOT NULL,

    document_id UUID NOT NULL
        REFERENCES documents(id)
        ON DELETE CASCADE,

    subject_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (document_id, subject_id)
);

CREATE INDEX document_acl_entries_subject_lookup_idx
ON document_acl_entries (
    tenant_id,
    subject_id,
    document_id
);
