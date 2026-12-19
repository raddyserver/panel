-- Change default agent_port from 2222 to 8481 to avoid colliding with Remnawave/SSH.
ALTER TABLE nodes ALTER COLUMN agent_port SET DEFAULT 8481;
