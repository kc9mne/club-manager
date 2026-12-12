# Club Manager

Membership, dues and bookkeeping for a small non-profit club — archery, shooting,
sportsmen's. A Windows desktop app: local SQLite, no server, no cloud account.

**One install per club.** The club's name, logo, membership types and chart of
accounts are all configuration, so the same build serves any number of clubs,
each with its own data folder and its own backups.

---

## Running it

```bash
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Run with hot reload |
| `npm test` | Full test suite |
| `npm run typecheck` | Typecheck main and renderer |
| `npm run build` | Build to `out/` |
| `npm run dist` | Windows installer into `release/` |
| `npm run seed:demo -- <folder>` | Fill a throwaway folder with a demo club |

To browse demo data without touching anything real:

```bash
npm run seed:demo -- C:\Temp\cm-demo
```

then start with `CLUB_MANAGER_DATA=C:\Temp\cm-demo`.

---

## Layout

```
src/main/       Electron main process — owns the database
  db/           connection, migrations, audit triggers
  repo.ts       membership SQL
  ledger.ts     double-entry posting, accounts, register
  reports.ts    monthly statement, 35/15 test
  postings.ts   dues payments -> journal entries
  import.ts     CSV parsing and the import planner
  backup.ts     snapshots, verification, rotation
  server.ts     local HTTP API
src/renderer/   React UI
test/           core, import, api and ledger tests
```

**The UI never touches SQLite.** It talks to an HTTP API on `127.0.0.1`, guarded
by a per-launch token. That boundary exists so a second laptop can serve event
check-in on the clubhouse LAN later without a rewrite, and so nothing ever opens
the database file twice.

---

## Bookkeeping

Real double-entry. The app is the club's book of record — it replaces the
spreadsheet, GnuCash or Manager.io, not just the membership list.

**Every entry must balance.** Enforced in `postEntry()`, not in a trigger:
SQLite has no deferred constraints, and a row-level trigger would reject the
legitimate intermediate state while a multi-line entry is being written.
`unbalancedEntries()` proves the invariant held and is surfaced in Setup; it
should always be empty.

**Money is integer cents.** Never floats, anywhere.

**Accounts nest.** "Operations → Ammunition", "Membership Dues → Family". The
club's statements are built out of those subtotals, so the tree is part of the
report rather than decoration.

**The UI speaks money-in and money-out**, with splits, and generates the debits
and credits underneath. A negative in a spreadsheet column becomes a debit on
the other side, which is what keeps the entry balanced without negative amounts.

**Dues post themselves.** Recording a payment on the Dues screen posts the
matching journal entry, against the income account belonging to that membership
type. The entry is keyed to the membership by `(source, source_id)`, so
re-saving a payment revises it rather than booking the income twice. If the
posting accounts are not configured, nothing is posted — it does not guess.

**Prior years' surplus is computed into equity.** There is no formal year-end
closing entry, so `retainedEarnings` is derived; without it the balance sheet
stops balancing the moment a club has more than one year of history.

**The Profit & Loss resets each year** while the balance sheet carries forward.
Both are in one monthly statement with opening / month / closing / year-to-date
columns — the shape treasurers already keep by hand.

### The 35/15 test

Revenue lines are tagged member, non-member, or not set. A 501(c)(7) risks its
exemption past roughly 35% of gross receipts from non-members, and that number
cannot be reconstructed at year end from a single "Fees" total. Untagged income
is reported separately rather than assumed to be member income — rounding in the
club's favour would defeat the point.

---

## Data, backups and branding

Everything lives in one folder: the database, the backups and the club's logo.

**Portable mode:** if a `club-data` folder sits next to the executable, the app
uses it instead of AppData. The whole thing then travels on a USB stick and
leaves nothing behind. `CLUB_MANAGER_DATA` overrides both.

**Everything soft-deletes** and **every change is audited by trigger**.
`src/main/db/audit.ts` generates the triggers from the live column list, so a
column added in a migration cannot silently escape the trail, and `audit_log`
refuses `UPDATE` and `DELETE` — append-only against the app itself.

That is the answer to *user error*, which is a different problem from *disaster*:
if the treasurer mis-keys forty rows, the log shows the previous values. Restoring
a backup would throw away everything else done that day.

**Backups** are taken through SQLite's online backup API, never a file copy — a
plain copy of a live WAL database can produce a file that will not open. Every
snapshot is opened and `integrity_check`-ed before it counts; one that fails is
deleted rather than left looking valid. Rotation keeps the newest N plus one per
month, so corruption unnoticed for a fortnight does not age out.

The second copy is a *folder*, not an OAuth login. Point it at Google Drive or
Dropbox and their client carries it off the machine. **The live database is never
put in a synced folder** — the sync client and the app corrupt each other.

The database runs `journal_mode=WAL` with `synchronous=FULL`: slower writes, but
it survives a hard power cut, which matters more on a clubhouse laptop than speed
does at a hundred members.

---

## Deliberately not here

**It does not file taxes.** The 990 series must be e-filed through an IRS
Authorized e-File Provider — an application and a compliance burden, not a
library. The plan is a completed worksheet a human files. Most clubs this size
file the free 990-N e-Postcard anyway.

**It does not process card payments.** Payments are *recorded*, not taken, which
keeps PCI scope at zero.

**No multi-currency, AP aging, payroll or investments.** No club this size needs
them, and each one is a way to get the basics wrong.

---

## Still open

Events and shoots, fundraisers and the year-end raffle register, bank
reconciliation against a statement, and the year-end reporting pack.

One thing worth checking for any club adopting this: whether the IRS Business
Master File actually lists it as the kind of exempt organisation it believes it
is. A 501(c)(7) social club and a 501(c)(3) charity differ on whether donations
are deductible, on how member versus non-member income has to be tracked, and
on whether the club can hold a raffle licence in its own right. A (c)(7) club
alongside a separate (c)(3) foundation is a common arrangement; the `entity`
table handles either.
