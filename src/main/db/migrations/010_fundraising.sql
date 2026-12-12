-- Fundraising shown apart from the club's ordinary running.
--
-- Her profit and loss does not mix the two. Dues, range fees and the bills
-- that go with them are added up on their own, and the brat stand and the
-- raffle are netted in a block underneath:
--
--   Total Income        262.00
--   Total Expenses      482.08
--   Net Income         (220.08)
--   Special Events    6,042.97
--   Total Net Income  5,822.89
--
-- Read that way it answers a question the combined figure hides: whether
-- the club covers its own running costs, or whether the fundraiser is
-- quietly paying for them. For one club we looked at, it was the fundraiser.
--
-- The flag is inherited: marking a parent marks everything beneath it.

ALTER TABLE account ADD COLUMN fundraising INTEGER NOT NULL DEFAULT 0
  CHECK (fundraising IN (0,1));

-- The groups the seeded chart puts fundraising in. A club that organises its
-- accounts differently can set the flag on whichever ones it uses.
UPDATE account SET fundraising = 1 WHERE code IN ('4400', '5500');
