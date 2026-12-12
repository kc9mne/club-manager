-- Money taken out to make change at an event.
--
-- A club draws, say, $300 from the bank so the brat stand can give change.
-- That is not an expense and the takings are not $300 larger for it -- it is
-- the club's own money sitting in a cash box for an afternoon, and it comes
-- straight back. Run through an expense line it overstates both income and
-- costs by the float, which matters: the non-member income test is a
-- percentage of income, and inflating income moves it.
--
-- So it is an asset. Taking it out moves money from the bank to the float;
-- the deposit afterwards is split between what was actually taken and the
-- float coming home, which cancels it. Both halves are ordinary entries on
-- the Money screen, and the bank side of each matches the statement.
--
-- The flag is so a club can point this at whichever account it uses.

ALTER TABLE account ADD COLUMN startup_funds INTEGER NOT NULL DEFAULT 0
  CHECK (startup_funds IN (0,1));

INSERT INTO account (id, entity_id, parent_id, code, name, type, is_bank, sort_order,
                     startup_funds, description)
VALUES (105, 1, 100, '1030', 'Event Startup Funds', 'asset', 0, 125, 1,
        'Change floats taken out for an event. Goes out before, comes back in the deposit.');
