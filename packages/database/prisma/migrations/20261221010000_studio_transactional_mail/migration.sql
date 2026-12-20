ALTER TABLE studio_members
  ADD COLUMN email_verified_at TIMESTAMPTZ(3),
  ADD COLUMN verification_pending BOOLEAN NOT NULL DEFAULT false;

-- Transactional outbox and single-use receipts. No addresses, private links,
-- passwords, or message bodies. The target is a member, invitation or order.
CREATE TABLE studio_mail (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('verify','reset','invite','delivery')),
  target_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ(3) NOT NULL,
  next_attempt_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TIMESTAMPTZ(3)
);
CREATE INDEX studio_mail_target_id_kind_idx ON studio_mail(target_id, kind);
CREATE INDEX studio_mail_sent_at_next_attempt_at_idx ON studio_mail(sent_at, next_attempt_at);
CREATE INDEX studio_mail_expires_at_idx ON studio_mail(expires_at);
