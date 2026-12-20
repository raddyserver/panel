-- Persistent manual ordering for Profiles (templates) and Managed Files.

ALTER TABLE templates
    ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

ALTER TABLE managed_files
    ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

WITH ranked AS (
    SELECT id, (ROW_NUMBER() OVER (ORDER BY name ASC, created_at ASC) - 1)::INT AS rn
    FROM templates
)
UPDATE templates AS t
SET sort_order = ranked.rn
FROM ranked
WHERE t.id = ranked.id;

WITH ranked AS (
    SELECT id, (ROW_NUMBER() OVER (ORDER BY rel_path ASC, created_at ASC) - 1)::INT AS rn
    FROM managed_files
)
UPDATE managed_files AS f
SET sort_order = ranked.rn
FROM ranked
WHERE f.id = ranked.id;
