-- Self-signed certificates without ACME/DNS providers and encrypted node setup bundle persistence.

ALTER TABLE certificates
    ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'acme'
        CHECK (mode IN ('acme', 'self_signed')),
    ADD COLUMN IF NOT EXISTS validity_days INTEGER NOT NULL DEFAULT 365
        CHECK (validity_days BETWEEN 1 AND 36500);

ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS node_cert_enc TEXT;
