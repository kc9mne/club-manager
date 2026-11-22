-- Dues should land in the income account that matches the membership type --
-- a family payment into "Family", a single into "Single" -- the way the club's
-- own statements already break it out.
--
-- Posting everything to the parent "Membership Dues" account instead made the
-- parent's total larger than the sum of its children, which looks like a
-- broken report even though the arithmetic is right.

ALTER TABLE membership_type ADD COLUMN income_account_id INTEGER REFERENCES account(id);

UPDATE membership_type SET income_account_id = 301 WHERE lower(name) = 'individual';
UPDATE membership_type SET income_account_id = 302 WHERE lower(name) = 'family';
UPDATE membership_type SET income_account_id = 301 WHERE lower(name) IN ('senior','youth','life');

-- The global setting stays as the fallback for any type without its own.
UPDATE app_setting SET value = '301' WHERE key = 'ledger_dues_income_account';
