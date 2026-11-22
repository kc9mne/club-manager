-- Starter rows. Everything here is a placeholder the club corrects in Setup;
-- dues are deliberately 0 so an unconfigured install cannot silently bill $0
-- as though it were a real amount -- the Setup wizard blocks until they're set.

-- Named by the club during Setup. Deliberately blank rather than a guess:
-- an EIN or tax status invented here could end up on a filing.
INSERT INTO entity (id, name, ein, tax_status, is_primary) VALUES
  (1, '', NULL, 'unknown', 1);

INSERT INTO membership_type
  (name, description, annual_dues_cents, required_work_hours, covers_household, sort_order) VALUES
  ('Individual', 'PLACEHOLDER - confirm dues in Setup', 0, 0, 0, 10),
  ('Family',     'PLACEHOLDER - covers everyone in the household', 0, 0, 1, 20),
  ('Senior',     'PLACEHOLDER - confirm age threshold and dues in Setup', 0, 0, 0, 30),
  ('Youth',      'PLACEHOLDER - confirm age threshold and dues in Setup', 0, 0, 0, 40),
  ('Life',       'PLACEHOLDER - one-time dues, no annual renewal', 0, 0, 0, 50),
  ('Honorary',   'PLACEHOLDER - no dues', 0, 0, 0, 60);

INSERT INTO app_setting (key, value) VALUES
  ('setup_complete', '0'),
  ('club_name', ''),
  ('club_city', ''),
  ('club_state', 'WI'),
  ('club_logo', ''),
  ('current_term_year', CAST(strftime('%Y','now') AS TEXT)),
  ('operator_name', 'Club Officer'),
  ('backup_dir', ''),
  ('backup_keep_rolling', '5'),
  ('backup_keep_monthly', '12');
