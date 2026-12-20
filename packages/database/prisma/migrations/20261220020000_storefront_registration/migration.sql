-- Existing storefronts retain their current registration behaviour.
-- No active customer, invitation, balance or production record changes.
ALTER TABLE studio_binding
  ADD COLUMN registration_paused BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN registration_limit INTEGER,
  ADD COLUMN registration_version INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT studio_registration_limit_range CHECK (registration_limit BETWEEN 1 AND 100000),
  ADD CONSTRAINT studio_registration_version_range CHECK (registration_version >= 0);

-- Old workers can stay live during a rolling upgrade. Only a fresh check
-- from an updated worker can qualify it for new public rehearsal orders.
ALTER TABLE studio_heartbeats ADD COLUMN media_target TEXT;
