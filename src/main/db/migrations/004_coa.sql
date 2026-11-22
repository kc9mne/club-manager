-- A starting chart of accounts for a small sportsmen's or archery club,
-- modelled on the structure these clubs' treasurers already keep by hand.
-- Clubs rename, add and retire accounts in Setup; this only saves them from
-- a blank page.
--
-- Member and non-member fee accounts are split from the start. For a
-- 501(c)(7) the 35/15 test depends on that number, and it cannot be
-- reconstructed at year end from a single "Fees" total.

INSERT INTO account (id, entity_id, parent_id, code, name, type, is_bank, sort_order) VALUES
  -- assets
  (100, 1, NULL, '1000', 'Checking / Savings',          'asset', 0, 100),
  (101, 1, 100,  '1010', 'Bank Account',                'asset', 1, 110),
  (102, 1, 100,  '1020', 'Petty Cash',                  'asset', 1, 120),
  -- is_bank so it gets its own register: money is received here and then
  -- transferred to the bank when the deposit is actually made, which is how
  -- these clubs already work (their sheets have a separate "deposited" date).
  (103, 1, NULL, '1100', 'Undeposited Funds',           'asset', 1, 130),

  -- equity
  (200, 1, NULL, '3000', 'Opening Balance Equity',      'net_assets', 0, 200),
  (201, 1, NULL, '3100', 'Unrestricted Net Assets',     'net_assets', 0, 210),

  -- income
  (300, 1, NULL, '4000', 'Membership Dues',             'revenue', 0, 300),
  (301, 1, 300,  '4010', 'Single',                      'revenue', 0, 310),
  (302, 1, 300,  '4020', 'Family',                      'revenue', 0, 320),
  (310, 1, NULL, '4100', 'Range & Practice Fees',       'revenue', 0, 330),
  (311, 1, 310,  '4110', 'Member Fees',                 'revenue', 0, 340),
  (312, 1, 310,  '4120', 'Daily Member Fees',           'revenue', 0, 350),
  (313, 1, 310,  '4130', 'Punch Cards',                 'revenue', 0, 360),
  (314, 1, 310,  '4140', 'Non-Member Fees',             'revenue', 0, 370),
  (320, 1, NULL, '4200', 'Shoot & Match Fees',          'revenue', 0, 380),
  (321, 1, 320,  '4210', 'Member Entries',              'revenue', 0, 390),
  (322, 1, 320,  '4220', 'Non-Member Entries',          'revenue', 0, 400),
  (330, 1, NULL, '4300', 'Merchandise & Supplies',      'revenue', 0, 410),
  (331, 1, 330,  '4310', 'Ammunition',                  'revenue', 0, 420),
  (332, 1, 330,  '4320', 'Club Wear',                   'revenue', 0, 430),
  (340, 1, NULL, '4400', 'Special Events Income',       'revenue', 0, 440),
  (341, 1, 340,  '4410', 'Food Stand',                  'revenue', 0, 450),
  (342, 1, 340,  '4420', 'Raffle',                      'revenue', 0, 460),
  (343, 1, 340,  '4430', 'Banquet',                     'revenue', 0, 470),
  (350, 1, NULL, '4500', 'Donations Received',          'revenue', 0, 480),
  (360, 1, NULL, '4900', 'Other Income',                'revenue', 0, 490),

  -- expenses
  (400, 1, NULL, '5000', 'Contract Services',           'expense', 0, 500),
  (401, 1, 400,  '5010', 'Accounting Fees',             'expense', 0, 510),
  (410, 1, NULL, '5100', 'Insurance',                   'expense', 0, 520),
  (420, 1, NULL, '5200', 'Lease',                       'expense', 0, 530),
  (430, 1, NULL, '5300', 'Licenses, Dues & Memberships', 'expense', 0, 540),
  (440, 1, NULL, '5400', 'Operations',                  'expense', 0, 550),
  (441, 1, 440,  '5410', 'Ammunition',                  'expense', 0, 560),
  (442, 1, 440,  '5420', 'Targets',                     'expense', 0, 570),
  (443, 1, 440,  '5430', 'Furniture & Equipment',       'expense', 0, 580),
  (444, 1, 440,  '5440', 'Miscellaneous Supplies',      'expense', 0, 590),
  (445, 1, 440,  '5450', 'Post Office Box Rental',      'expense', 0, 600),
  (446, 1, 440,  '5460', 'Grounds & Maintenance',       'expense', 0, 610),
  (447, 1, 440,  '5470', 'Utilities',                   'expense', 0, 620),
  (450, 1, NULL, '5500', 'Special Events Purchases',    'expense', 0, 630),
  (460, 1, NULL, '5600', 'Donations Made',              'expense', 0, 640),
  (470, 1, NULL, '5700', 'Reimbursable',                'expense', 0, 650),
  (480, 1, NULL, '5800', 'Bank Service Charges',        'expense', 0, 660),
  (490, 1, NULL, '5900', 'Other Expense',               'expense', 0, 670);

-- Which accounts the app posts to automatically. Set during Setup; a dues
-- payment with these unset simply is not posted rather than guessing.
INSERT INTO app_setting (key, value) VALUES
  ('ledger_dues_income_account', '300'),
  ('ledger_receipts_account', '103'),
  ('ledger_autopost_dues', '1');

-- ---------------------------------------------------------------------------
-- Widen membership.payment_method. SQLite cannot alter a CHECK constraint, so
-- the table is rebuilt. Nothing holds a foreign key INTO membership, which is
-- what makes this safe. Audit triggers are regenerated on every startup.
-- ---------------------------------------------------------------------------
CREATE TABLE membership_rebuild (
  id                  INTEGER PRIMARY KEY,
  household_id        INTEGER NOT NULL REFERENCES household(id),
  membership_type_id  INTEGER NOT NULL REFERENCES membership_type(id),
  entity_id           INTEGER NOT NULL REFERENCES entity(id),
  term_year           INTEGER NOT NULL CHECK (term_year BETWEEN 1900 AND 2200),
  dues_cents          INTEGER NOT NULL DEFAULT 0 CHECK (dues_cents >= 0),
  amount_paid_cents   INTEGER NOT NULL DEFAULT 0 CHECK (amount_paid_cents >= 0),
  paid_on             TEXT,
  payment_method      TEXT CHECK (payment_method IS NULL OR
                        payment_method IN ('cash','check','card','venmo','square','eft','other')),
  payment_reference   TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','paid','waived','void')),
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at          TEXT
);

INSERT INTO membership_rebuild
  SELECT id, household_id, membership_type_id, entity_id, term_year, dues_cents,
         amount_paid_cents, paid_on, payment_method, payment_reference, status,
         notes, created_at, updated_at, deleted_at
    FROM membership;

DROP TABLE membership;
ALTER TABLE membership_rebuild RENAME TO membership;

CREATE UNIQUE INDEX membership_household_year_uq
  ON membership(household_id, term_year) WHERE deleted_at IS NULL;
CREATE INDEX membership_year_idx ON membership(term_year);
