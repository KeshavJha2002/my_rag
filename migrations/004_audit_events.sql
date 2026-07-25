CREATE TABLE audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    tenant_id UUID NOT NULL,
    actor_id UUID,
    actor_type TEXT NOT NULL,

    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id UUID,

    request_id TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_events_tenant_created_idx
ON audit_events (tenant_id, created_at DESC);