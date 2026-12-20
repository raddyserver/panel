-- Track deployed managed-file + certificate bundle hash per node for accurate drift detection.

ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS last_deployed_files_sha256 TEXT;
