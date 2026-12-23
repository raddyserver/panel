-- Persistent manual ordering for Nodes.

ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

WITH ranked AS (
    SELECT id, (ROW_NUMBER() OVER (ORDER BY name ASC, created_at ASC) - 1)::INT AS rn
    FROM nodes
)
UPDATE nodes AS n
SET sort_order = ranked.rn
FROM ranked
WHERE n.id = ranked.id;

CREATE INDEX IF NOT EXISTS idx_nodes_sort_order ON nodes (sort_order ASC, name ASC);
