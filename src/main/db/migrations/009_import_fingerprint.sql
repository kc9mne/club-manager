-- Lets a re-import notice a row that was edited in the spreadsheet.
--
-- An imported row is identified by its tab name and row number, which is what
-- makes re-importing safe. But that key says nothing about the row's contents,
-- so correcting a figure in Excel and importing again left the old, wrong
-- entry in place without a word. A treasurer fixing a typo would reasonably
-- believe the correction had come across.
--
-- The fingerprint is a hash of what the row actually said, so a changed row
-- can be told apart from an unchanged one and offered as an update.

ALTER TABLE journal_entry ADD COLUMN source_fingerprint TEXT;
