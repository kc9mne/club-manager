-- Named people with a PIN, so the audit trail records who actually did
-- something rather than whatever name happened to be in Settings.
--
-- A PIN on a shared clubhouse laptop is a way of attributing work and keeping
-- a volunteer out of the books -- it is not protection against someone who has
-- the machine. The database is not encrypted and the backups are plain files;
-- the laptop itself is still the real control.

CREATE TABLE app_user (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT 'volunteer'
                  CHECK (role IN ('treasurer','officer','volunteer')),
  -- scrypt, with a per-user salt. The PIN itself is never stored.
  pin_hash        TEXT,
  pin_salt        TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  last_seen_at    TEXT,
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at      TEXT
);
CREATE UNIQUE INDEX app_user_name_uq ON app_user(name) WHERE deleted_at IS NULL;
