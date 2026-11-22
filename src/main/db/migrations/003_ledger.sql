-- Double-entry bookkeeping.
--
-- Every amount is INTEGER cents. Every journal entry must have total debits
-- equal to total credits -- that invariant is enforced in postEntry() because
-- SQLite has no deferred constraints and a row-level trigger would reject the
-- legitimate intermediate state while a multi-line entry is being written.
-- `unbalancedEntries()` exists to prove it held, and is surfaced in Setup.

CREATE TABLE account (
  id          INTEGER PRIMARY KEY,
  entity_id   INTEGER NOT NULL REFERENCES entity(id),
  -- Accounts nest one level or more: "Operations > Ammunition",
  -- "Practice Fees > Punch Cards". The club's existing statements are built
  -- out of these subtotals, so the tree is part of the report, not decoration.
  parent_id   INTEGER REFERENCES account(id),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL
              CHECK (type IN ('asset','liability','net_assets','revenue','expense')),
  -- a real-world account with a statement to reconcile against
  is_bank     INTEGER NOT NULL DEFAULT 0 CHECK (is_bank IN (0,1)),
  description TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at  TEXT
);
CREATE UNIQUE INDEX account_code_uq ON account(entity_id, code) WHERE deleted_at IS NULL;
CREATE INDEX account_type_idx   ON account(type);
CREATE INDEX account_parent_idx ON account(parent_id);

CREATE TABLE bank_reconciliation (
  id                       INTEGER PRIMARY KEY,
  account_id               INTEGER NOT NULL REFERENCES account(id),
  statement_date           TEXT NOT NULL,
  statement_balance_cents  INTEGER NOT NULL,
  completed_at             TEXT,
  notes                    TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at               TEXT
);
CREATE INDEX bank_rec_account_idx ON bank_reconciliation(account_id, statement_date);

CREATE TABLE journal_entry (
  id          INTEGER PRIMARY KEY,
  entity_id   INTEGER NOT NULL REFERENCES entity(id),
  entry_date  TEXT NOT NULL,
  memo        TEXT,
  reference   TEXT,
  payee       TEXT,
  -- 'dues' entries are generated from a membership payment and stay in step
  -- with it; 'manual' is typed by a person.
  source      TEXT NOT NULL DEFAULT 'manual'
              CHECK (source IN ('manual','dues','import','opening')),
  source_id   INTEGER,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at  TEXT
);
CREATE INDEX journal_entry_date_idx ON journal_entry(entry_date);
-- one live generated entry per source record, so re-saving a payment updates
-- rather than posting the income twice
CREATE UNIQUE INDEX journal_entry_source_uq
  ON journal_entry(source, source_id) WHERE source_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE journal_line (
  id                 INTEGER PRIMARY KEY,
  entry_id           INTEGER NOT NULL REFERENCES journal_entry(id) ON DELETE CASCADE,
  account_id         INTEGER NOT NULL REFERENCES account(id),
  debit_cents        INTEGER NOT NULL DEFAULT 0 CHECK (debit_cents  >= 0),
  credit_cents       INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  memo               TEXT,
  member_id          INTEGER REFERENCES member(id),
  -- For a 501(c)(7) the 35/15 test turns on how much income came from
  -- non-members, so revenue is tagged as it is recorded rather than
  -- reconstructed from memory at year end.
  member_scope       TEXT NOT NULL DEFAULT 'n/a'
                     CHECK (member_scope IN ('member','nonmember','n/a')),
  reconciliation_id  INTEGER REFERENCES bank_reconciliation(id),
  cleared_on         TEXT,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  -- exactly one side carries the amount, and it is never zero on both
  CHECK ((debit_cents = 0) <> (credit_cents = 0))
);
CREATE INDEX journal_line_entry_idx   ON journal_line(entry_id);
CREATE INDEX journal_line_account_idx ON journal_line(account_id);
CREATE INDEX journal_line_recon_idx   ON journal_line(reconciliation_id);
