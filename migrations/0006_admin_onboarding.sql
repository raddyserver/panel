-- Mandatory first-login credential update for bootstrapped administrator accounts.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS must_change_credentials BOOLEAN NOT NULL DEFAULT FALSE;
