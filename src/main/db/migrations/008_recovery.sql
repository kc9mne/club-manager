-- A way back in when the only treasurer forgets their PIN.
--
-- Without this, a sole treasurer who forgets their PIN is locked out of their
-- own books for good: resetting a PIN needs the 'admin' capability, and only a
-- signed-in treasurer has it.
--
-- Why a code rather than a "reset my PIN" button on the sign-in screen: the one
-- real job the PIN has is keeping a helper taking money at an event out of the
-- chart of accounts. A button anyone at the keyboard can press would remove
-- that. A code needs either the written copy or the records folder -- which the
-- treasurer at home has and a helper at a check-in table does not.
--
-- Deliberately NOT in AUDITED_TABLES: the audit log is append-only, readable
-- from the Activity screen and copied into every backup, which is no place for
-- a credential. The PIN change it causes is audited on app_user instead, under
-- an actor that says the recovery code was used.

CREATE TABLE club_recovery (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  -- scrypt, same as a PIN. The code itself is never stored.
  code_hash       TEXT NOT NULL,
  code_salt       TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at    TEXT
);
