CREATE TABLE IF NOT EXISTS global_vars (
    key TEXT PRIMARY KEY,
    value_text TEXT NOT NULL,
    is_secret BOOLEAN NOT NULL DEFAULT FALSE,
    description TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS node_groups (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'indigo'
        CHECK (color IN ('indigo', 'emerald', 'amber', 'sky', 'rose', 'violet', 'slate')),
    vars JSONB NOT NULL DEFAULT '{}'::jsonb,
    secret_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_node_groups_sort_order ON node_groups(sort_order ASC, name ASC);

ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES node_groups(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_nodes_group_id ON nodes(group_id);

CREATE TABLE IF NOT EXISTS secret_redaction_history (
    id BIGSERIAL PRIMARY KEY,
    ciphertext TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

