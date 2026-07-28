CREATE TABLE reconciliation_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    worker_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    prefix TEXT,

    status TEXT NOT NULL CHECK (
        status IN (
            'running',
            'completed',
            'failed'
        )
    ),

    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ,

    last_cursor TEXT,

    discovered_count INTEGER NOT NULL DEFAULT 0 CHECK (discovered_count >= 0),
    changed_count INTEGER NOT NULL DEFAULT 0 CHECK (changed_count >= 0),
    deleted_count INTEGER NOT NULL DEFAULT 0 CHECK (deleted_count >= 0),
    unchanged_count INTEGER NOT NULL DEFAULT 0 CHECK (unchanged_count >= 0),

    error_message TEXT
);

CREATE INDEX reconciliation_runs_scope_status_idx
ON reconciliation_runs (
    bucket,
    prefix,
    status,
    started_at DESC
);
