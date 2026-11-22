-- Clubs do not all run on the calendar. One of these runs January to December,
-- another April to March, so the financial year start is configuration rather
-- than an assumption baked into the reports.
--
-- Stored as the starting month, 1-12. The fiscal year is labelled by the
-- calendar year it STARTS in: with a start month of 4, "2026" means
-- April 2026 through March 2027.
INSERT INTO app_setting (key, value) VALUES ('fiscal_year_start_month', '1');

-- A second real bank account: card and online payments land separately from
-- the main checking account, which is how these clubs keep Square and Venmo
-- money distinguishable before it is swept across.
INSERT INTO account (id, entity_id, parent_id, code, name, type, is_bank, description, sort_order) VALUES
  (104, 1, 100, '1015', 'Card & Online Payments', 'asset', 1,
   'Where Square, Venmo and card takings land before transfer', 115);

UPDATE account SET name = 'Main Checking' WHERE id = 101 AND name = 'Bank Account';
