-- Club Manager initial schema.
-- Conventions:
--   * money is always INTEGER cents, never float
--   * dates are ISO-8601 TEXT ('YYYY-MM-DD' or full timestamp with Z)
--   * every user-facing table soft-deletes via deleted_at; nothing is hard-deleted
--   * every money-bearing row carries entity_id so a future (c)(3) foundation
--     can coexist with the (c)(7) club without a migration

-- NOTE: schema_migration is bootstrapped by applyMigrations() before any
-- migration runs, so it is deliberately not created here.

CREATE TABLE app_setting (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

-- ---------------------------------------------------------------- entities --
-- One row for a single-org club. A second row appears only if the club turns
-- out to run a separate 501(c)(3) foundation alongside the (c)(7).
CREATE TABLE entity (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  ein         TEXT,
  tax_status  TEXT NOT NULL DEFAULT 'unknown'
              CHECK (tax_status IN ('501c3','501c7','other','unknown')),
  is_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- -------------------------------------------------------------- households --
-- The billing unit. A family membership is one household with several members;
-- an individual membership is a household of one.
CREATE TABLE household (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  address1     TEXT,
  address2     TEXT,
  city         TEXT,
  state        TEXT DEFAULT 'WI',
  postal_code  TEXT,
  phone        TEXT,
  email        TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at   TEXT
);

-- ----------------------------------------------------------------- members --
CREATE TABLE member (
  id             INTEGER PRIMARY KEY,
  household_id   INTEGER NOT NULL REFERENCES household(id),
  member_number  TEXT,
  first_name     TEXT NOT NULL,
  last_name      TEXT NOT NULL,
  email          TEXT,
  phone          TEXT,
  date_of_birth  TEXT,
  is_primary     INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  status         TEXT NOT NULL DEFAULT 'active'
                 CHECK (status IN ('active','lapsed','resigned','deceased','honorary')),
  nfaa_number    TEXT,
  joined_on      TEXT,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at     TEXT
);
CREATE INDEX member_household_idx ON member(household_id);
CREATE INDEX member_name_idx      ON member(last_name, first_name);
CREATE UNIQUE INDEX member_number_uq
  ON member(member_number) WHERE member_number IS NOT NULL AND deleted_at IS NULL;

-- -------------------------------------------------------- membership types --
CREATE TABLE membership_type (
  id                   INTEGER PRIMARY KEY,
  name                 TEXT NOT NULL,
  description          TEXT,
  annual_dues_cents    INTEGER NOT NULL DEFAULT 0 CHECK (annual_dues_cents >= 0),
  required_work_hours  REAL NOT NULL DEFAULT 0 CHECK (required_work_hours >= 0),
  covers_household     INTEGER NOT NULL DEFAULT 0 CHECK (covers_household IN (0,1)),
  sort_order           INTEGER NOT NULL DEFAULT 0,
  active               INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at           TEXT
);
CREATE UNIQUE INDEX membership_type_name_uq
  ON membership_type(name) WHERE deleted_at IS NULL;

-- --------------------------------------------------------- annual dues term --
CREATE TABLE membership (
  id                  INTEGER PRIMARY KEY,
  household_id        INTEGER NOT NULL REFERENCES household(id),
  membership_type_id  INTEGER NOT NULL REFERENCES membership_type(id),
  entity_id           INTEGER NOT NULL REFERENCES entity(id),
  term_year           INTEGER NOT NULL CHECK (term_year BETWEEN 1957 AND 2200),
  dues_cents          INTEGER NOT NULL DEFAULT 0 CHECK (dues_cents >= 0),
  amount_paid_cents   INTEGER NOT NULL DEFAULT 0 CHECK (amount_paid_cents >= 0),
  paid_on             TEXT,
  payment_method      TEXT CHECK (payment_method IS NULL OR
                        payment_method IN ('cash','check','square','other')),
  payment_reference   TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','paid','waived','void')),
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at          TEXT
);
-- one live membership per household per year; voided/deleted rows don't block re-entry
CREATE UNIQUE INDEX membership_household_year_uq
  ON membership(household_id, term_year) WHERE deleted_at IS NULL;
CREATE INDEX membership_year_idx ON membership(term_year);

-- -------------------------------------------------------------- work hours --
CREATE TABLE work_hour_entry (
  id           INTEGER PRIMARY KEY,
  member_id    INTEGER NOT NULL REFERENCES member(id),
  term_year    INTEGER NOT NULL CHECK (term_year BETWEEN 1957 AND 2200),
  worked_on    TEXT NOT NULL,
  hours        REAL NOT NULL CHECK (hours > 0 AND hours <= 24),
  activity     TEXT NOT NULL,
  approved_by  TEXT,
  approved_at  TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at   TEXT
);
CREATE INDEX work_hour_member_year_idx ON work_hour_entry(member_id, term_year);

-- ------------------------------------------------------------- audit trail --
-- Append-only. This is the answer to "the treasurer mis-keyed forty rows",
-- which restoring a backup would solve badly.
CREATE TABLE audit_log (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL,
  actor        TEXT NOT NULL,
  table_name   TEXT NOT NULL,
  row_id       INTEGER,
  action       TEXT NOT NULL CHECK (action IN ('insert','update','delete')),
  before_json  TEXT,
  after_json   TEXT
);
CREATE INDEX audit_log_table_row_idx ON audit_log(table_name, row_id);
CREATE INDEX audit_log_at_idx        ON audit_log(at);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

-- Holds the name of whoever is operating the app, so the audit triggers can
-- stamp it. Single row, rewritten at sign-in. Not a temp table: permanent
-- triggers referencing temp tables are fragile across connections.
CREATE TABLE _audit_actor (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  actor  TEXT NOT NULL DEFAULT 'system'
);
INSERT INTO _audit_actor (id, actor) VALUES (1, 'system');
