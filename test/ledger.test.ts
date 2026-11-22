import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor, type DB } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import * as L from '../src/main/ledger.ts'
import { buildStatement, buildComparison, nonMemberIncome, fiscalYearStart, fiscalYearEnd }
  from '../src/main/reports.ts'

// account ids seeded by 004_coa
const BANK = 101
const DUES_SINGLE = 301
const NONMEMBER_FEES = 314
const AMMO_EXPENSE = 441
const ACCOUNTING = 401

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-led-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'Treasurer')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

const deposit = (db: DB, date: string, cents: number, incomeAccount = DUES_SINGLE, scope: L.MemberScope = 'member') =>
  L.postEntry(db, {
    entry_date: date,
    memo: 'Deposit',
    lines: [
      { account_id: BANK, debit_cents: cents },
      { account_id: incomeAccount, credit_cents: cents, member_scope: scope }
    ]
  })

const spend = (db: DB, date: string, cents: number, expenseAccount = AMMO_EXPENSE, payee = 'Supplier') =>
  L.postEntry(db, {
    entry_date: date,
    payee,
    lines: [
      { account_id: expenseAccount, debit_cents: cents },
      { account_id: BANK, credit_cents: cents }
    ]
  })

// ------------------------------------------------------------- chart of accounts
test('the seeded chart of accounts is a usable tree', () => {
  withDb((db) => {
    const accounts = L.listAccounts(db)
    assert.ok(accounts.length > 25)

    const bank = accounts.find((a) => a.id === BANK)!
    assert.equal(bank.is_bank, 1)
    assert.equal(bank.type, 'asset')
    assert.ok(bank.parent_id, 'bank sits under Checking / Savings')

    // the member / non-member split exists from the start -- the 35/15 test needs it
    assert.ok(accounts.some((a) => a.name === 'Non-Member Fees'))
    assert.ok(accounts.some((a) => a.name === 'Member Fees'))
  })
})

test('normal balance side is right for every account type', () => {
  assert.equal(L.isDebitNormal('asset'), true)
  assert.equal(L.isDebitNormal('expense'), true)
  assert.equal(L.isDebitNormal('revenue'), false)
  assert.equal(L.isDebitNormal('liability'), false)
  assert.equal(L.isDebitNormal('net_assets'), false)

  assert.equal(L.signedBalance('asset', 500, 200), 300)
  assert.equal(L.signedBalance('revenue', 0, 900), 900, 'income reads positive, not negative')
  assert.equal(L.signedBalance('expense', 250, 0), 250)
})

// -------------------------------------------------------------------- posting
test('a balanced entry posts and reads back', () => {
  withDb((db) => {
    const id = deposit(db, '2026-03-01', 7500)
    const entry = L.getEntry(db, id)!
    assert.equal(entry.lines.length, 2)
    assert.equal(entry.lines.reduce((a, l) => a + l.debit_cents, 0), 7500)
    assert.equal(entry.lines.reduce((a, l) => a + l.credit_cents, 0), 7500)
    assert.ok(entry.lines[0]!.account_name, 'lines carry their account name for display')
  })
})

test('an unbalanced entry is refused, in plain language, and writes nothing', () => {
  withDb((db) => {
    assert.throws(() => L.postEntry(db, {
      entry_date: '2026-03-01',
      lines: [
        { account_id: BANK, debit_cents: 10000 },
        { account_id: DUES_SINGLE, credit_cents: 9000 }
      ]
    }), /out of balance by \$10\.00/)

    assert.equal(L.listEntries(db).length, 0, 'nothing was written')
  })
})

test('a line cannot be both a debit and a credit, nor zero', () => {
  withDb((db) => {
    assert.throws(() => L.postEntry(db, {
      entry_date: '2026-03-01',
      lines: [
        { account_id: BANK, debit_cents: 100, credit_cents: 100 },
        { account_id: DUES_SINGLE, credit_cents: 100 }
      ]
    }), /either a debit or a credit/)

    assert.throws(() => L.postEntry(db, {
      entry_date: '2026-03-01',
      lines: [
        { account_id: BANK, debit_cents: 0 },
        { account_id: DUES_SINGLE, credit_cents: 0 }
      ]
    }), /either a debit or a credit/)
  })
})

test('negative amounts are refused rather than silently flipped', () => {
  withDb((db) => {
    assert.throws(() => L.postEntry(db, {
      entry_date: '2026-03-01',
      lines: [
        { account_id: BANK, debit_cents: -5000 },
        { account_id: DUES_SINGLE, credit_cents: -5000 }
      ]
    }), /cannot be negative/)
  })
})

test('an entry needs a real date and at least two lines', () => {
  withDb((db) => {
    assert.throws(() => L.postEntry(db, { entry_date: 'March 1st', lines: [] }), /needs a date/)
    assert.throws(() => L.postEntry(db, {
      entry_date: '2026-03-01',
      lines: [{ account_id: BANK, debit_cents: 100 }]
    }), /at least two lines/)
  })
})

test("a real split deposit balances, with the sheet's negative as a debit", () => {
  withDb((db) => {
    // Straight from the club's own register: one $103.00 Venmo deposit covering
    // $30 ammunition, $75 family dues and a -$2.00 member-fee adjustment.
    // A negative in a spreadsheet column is a debit here, which is what keeps
    // the entry balanced instead of needing a negative amount.
    const id = L.postEntry(db, {
      entry_date: '2026-04-17',
      memo: 'Jane Novak - Venmo',
      lines: [
        { account_id: BANK, debit_cents: 10300 },
        { account_id: 331, credit_cents: 3000, member_scope: 'member' },   // Ammunition
        { account_id: 302, credit_cents: 7500, member_scope: 'member' },   // Family dues
        { account_id: 311, debit_cents: 200, member_scope: 'member' }      // Member fee adjustment
      ]
    })

    const entry = L.getEntry(db, id)!
    assert.equal(entry.lines.length, 4)
    assert.equal(entry.lines.reduce((a, l) => a + l.debit_cents, 0), 10500)
    assert.equal(entry.lines.reduce((a, l) => a + l.credit_cents, 0), 10500)
    assert.equal(L.register(db, BANK)[0]!.running_cents, 10300, 'the bank still moved by $103.00')
  })
})

test('updating an entry replaces its lines and re-checks the balance', () => {
  withDb((db) => {
    const id = deposit(db, '2026-03-01', 7500)

    L.updateEntry(db, id, {
      entry_date: '2026-03-02',
      memo: 'Corrected',
      lines: [
        { account_id: BANK, debit_cents: 9000 },
        { account_id: DUES_SINGLE, credit_cents: 9000 }
      ]
    })
    const entry = L.getEntry(db, id)!
    assert.equal(entry.entry_date, '2026-03-02')
    assert.equal(entry.lines.length, 2, 'old lines are gone, not duplicated')
    assert.equal(entry.lines[0]!.debit_cents, 9000)

    assert.throws(() => L.updateEntry(db, id, {
      entry_date: '2026-03-02',
      lines: [
        { account_id: BANK, debit_cents: 1 },
        { account_id: DUES_SINGLE, credit_cents: 2 }
      ]
    }), /out of balance/)

    assert.equal(L.getEntry(db, id)!.lines[0]!.debit_cents, 9000, 'the rejected edit changed nothing')
  })
})

// ------------------------------------------------------------------- integrity
test('the books balance, and nothing slipped past postEntry', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 7500)
    deposit(db, '2026-02-10', 9000, NONMEMBER_FEES, 'nonmember')
    spend(db, '2026-01-15', 36997)
    spend(db, '2026-01-17', 2500, ACCOUNTING, 'H & R Block')

    const tb = L.trialBalance(db)
    assert.equal(tb.balanced, true, 'total debits must equal total credits')
    assert.equal(tb.totalDebit, tb.totalCredit)
    assert.deepEqual(L.unbalancedEntries(db), [])

    const bank = tb.rows.find((r) => r.account.id === BANK)!
    assert.equal(bank.balance, 7500 + 9000 - 36997 - 2500)
  })
})

test('a voided entry drops out of the totals but stays in the audit trail', () => {
  withDb((db) => {
    const keep = deposit(db, '2026-01-10', 7500)
    const oops = deposit(db, '2026-01-11', 50000)
    assert.equal(L.trialBalance(db).rows.find((r) => r.account.id === BANK)!.balance, 57500)

    L.voidEntry(db, oops)
    assert.equal(L.trialBalance(db).rows.find((r) => r.account.id === BANK)!.balance, 7500)
    assert.equal(L.listEntries(db).length, 1)
    assert.ok(L.getEntry(db, keep))
    assert.equal(L.getEntry(db, oops), undefined)

    const trail = db.prepare('SELECT COUNT(*) c FROM audit_log WHERE table_name = ?')
      .get('journal_entry') as { c: number }
    assert.ok(trail.c > 0, 'the void itself is recorded')
  })
})

test('an account with history cannot be deleted, only retired', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 7500)
    assert.throws(() => L.deleteAccount(db, BANK), /Retire it instead/)
    assert.throws(() => L.deleteAccount(db, 100), /accounts underneath this one/)

    const unused = L.createAccount(db, { code: '4950', name: 'Scrap', type: 'revenue' })
    L.deleteAccount(db, unused)
    assert.equal(L.getAccount(db, unused), undefined)
  })
})

test('an account cannot be made its own parent', () => {
  withDb((db) => {
    assert.throws(() => L.updateAccount(db, BANK, { parent_id: BANK }), /cannot be its own parent/)
  })
})

// -------------------------------------------------------------------- register
test('the bank register runs a correct balance in date order', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 10000)
    spend(db, '2026-01-15', 2500, ACCOUNTING)
    deposit(db, '2026-02-01', 5000)

    const rows = L.register(db, BANK)
    assert.deepEqual(rows.map((r) => r.running_cents), [10000, 7500, 12500])
    assert.equal(rows[1]!.payee, 'Supplier')
    assert.ok(rows[0]!.other_accounts.length > 0, 'shows the other side of the transaction')
  })
})

test('a windowed register still starts from the true opening balance', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 10000)
    deposit(db, '2026-02-05', 2500)

    const feb = L.register(db, BANK, { from: '2026-02-01', to: '2026-02-28' })
    assert.equal(feb.length, 1)
    assert.equal(feb[0]!.running_cents, 12500, 'January is carried in, not ignored')
  })
})

test('clearing a line for reconciliation sticks', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 10000)
    const row = L.register(db, BANK)[0]!
    assert.equal(row.cleared_on, null)
    L.setCleared(db, row.line_id, '2026-01-31')
    assert.equal(L.register(db, BANK)[0]!.cleared_on, '2026-01-31')
  })
})

// ------------------------------------------------------------------ statement
test('the balance sheet balances against the statement of activities', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 22500)
    spend(db, '2026-01-15', 36997)
    spend(db, '2026-01-17', 2500, ACCOUNTING)
    deposit(db, '2026-02-10', 9000, NONMEMBER_FEES, 'nonmember')

    const s = buildStatement(db, '2026-02-01', '2026-02-28')

    assert.equal(s.balanceSheet.balances, true,
      'assets must equal liabilities + equity + net income')
    assert.equal(s.balanceSheet.totalAssets, s.balanceSheet.totalLiabilitiesAndEquity)

    // February only
    assert.equal(s.activities.income.total.period, 9000)
    assert.equal(s.activities.expenses.total.period, 0)
    assert.equal(s.activities.net.period, 9000)

    // year to date picks up January too
    assert.equal(s.activities.income.total.ytd, 31500)
    assert.equal(s.activities.expenses.total.ytd, 39497)
    assert.equal(s.activities.net.ytd, 31500 - 39497)
  })
})

test('opening plus the period equals the closing balance', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 10000)
    deposit(db, '2026-02-10', 2500)

    const feb = buildStatement(db, '2026-02-01', '2026-02-28')
    const assets = feb.balanceSheet.assets
    assert.equal(assets.total.opening, 10000)
    assert.equal(assets.total.period, 2500)
    assert.equal(assets.total.closing, 12500)
  })
})

test('parent accounts carry the total of everything beneath them', () => {
  withDb((db) => {
    // two different children of Operations (440)
    spend(db, '2026-01-05', 36997, 441)   // Ammunition
    spend(db, '2026-01-06', 4000, 442)    // Targets

    const s = buildStatement(db, '2026-01-01', '2026-01-31')
    const operations = s.activities.expenses.lines.find((l) => l.code === '5400')!
    assert.equal(operations.isParent, true)
    assert.equal(operations.period, 40997, 'subtotal rolls the children up')

    const ammo = s.activities.expenses.lines.find((l) => l.code === '5410')!
    assert.equal(ammo.period, 36997)
    assert.equal(ammo.depth, 1)
  })
})

test('accounts with no activity are left off the statement', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 10000)
    const s = buildStatement(db, '2026-01-01', '2026-01-31')
    assert.ok(!s.activities.expenses.lines.some((l) => l.code === '5100'),
      'unused Insurance account is not printed')
    assert.ok(s.activities.income.lines.some((l) => l.code === '4010'))
  })
})

// ------------------------------------------------------------------- 35 / 15
test('non-member income is measured, and untagged income is not assumed friendly', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 60000, DUES_SINGLE, 'member')
    deposit(db, '2026-02-10', 30000, NONMEMBER_FEES, 'nonmember')
    deposit(db, '2026-03-10', 10000, 360, 'n/a')   // Other Income, untagged

    const r = nonMemberIncome(db, '2026-01-01', '2026-12-31')
    assert.equal(r.memberCents, 60000)
    assert.equal(r.nonMemberCents, 30000)
    assert.equal(r.untaggedCents, 10000)
    assert.equal(r.totalCents, 100000)
    assert.equal(r.nonMemberPercent, 30)
    assert.equal(r.overThreshold, false)
    assert.ok(r.byAccount.length >= 3)
  })
})

test('crossing the 35% line is flagged', () => {
  withDb((db) => {
    deposit(db, '2026-01-10', 50000, DUES_SINGLE, 'member')
    deposit(db, '2026-02-10', 40000, NONMEMBER_FEES, 'nonmember')

    const r = nonMemberIncome(db, '2026-01-01', '2026-12-31')
    assert.ok(r.nonMemberPercent > 35)
    assert.equal(r.overThreshold, true)
  })
})

test('an empty year reports zero rather than dividing by zero', () => {
  withDb((db) => {
    const r = nonMemberIncome(db, '2026-01-01', '2026-12-31')
    assert.equal(r.totalCents, 0)
    assert.equal(r.nonMemberPercent, 0)
    assert.equal(r.overThreshold, false)
  })
})

test('the P&L starts again each year, while the balance sheet carries forward', () => {
  withDb((db) => {
    deposit(db, '2025-06-01', 50000)        // prior year
    deposit(db, '2026-01-10', 10000)        // this year, before the period
    deposit(db, '2026-03-05', 2500)         // the period itself

    const march = buildStatement(db, '2026-03-01', '2026-03-31')

    assert.equal(march.activities.income.total.opening, 10000,
      'last year must not be rolled into this year of the Profit & Loss')
    assert.equal(march.activities.income.total.period, 2500)
    assert.equal(march.activities.income.total.ytd, 12500)

    assert.equal(march.balanceSheet.assets.total.opening, 60000,
      'the bank balance does carry forward across the year end')
    assert.equal(march.balanceSheet.assets.total.closing, 62500)
    assert.equal(march.balanceSheet.balances, true)
  })
})

// ------------------------------------------------------- financial year
test('the financial year start is worked out correctly for any start month', () => {
  // calendar year club
  assert.equal(fiscalYearStart('2026-03-15', 1), '2026-01-01')
  assert.equal(fiscalYearStart('2026-12-31', 1), '2026-01-01')

  // April-to-March club: March belongs to the year that began the previous April
  assert.equal(fiscalYearStart('2026-04-01', 4), '2026-04-01')
  assert.equal(fiscalYearStart('2026-11-22', 4), '2026-04-01')
  assert.equal(fiscalYearStart('2027-03-31', 4), '2026-04-01')
  assert.equal(fiscalYearStart('2027-04-01', 4), '2027-04-01')

  // and the year ends the day before it starts again
  assert.equal(fiscalYearEnd('2026-04-01'), '2027-03-31')
  assert.equal(fiscalYearEnd('2026-01-01'), '2026-12-31')

  // nonsense start months are clamped rather than producing a broken date
  assert.equal(fiscalYearStart('2026-06-01', 0), '2026-01-01')
  assert.equal(fiscalYearStart('2026-06-01', 13), '2025-12-01')
})

test('year-to-date follows the club financial year, not the calendar', () => {
  withDb((db) => {
    deposit(db, '2026-02-10', 10000)   // before an April start, after a January start
    deposit(db, '2026-05-10', 2500)
    deposit(db, '2026-11-10', 4000)

    // January-start club in November: everything this calendar year counts
    const calendar = buildStatement(db, '2026-11-01', '2026-11-30', 1)
    assert.equal(calendar.activities.income.total.ytd, 16500)

    // April-start club in November: February fell in the PREVIOUS financial year
    const april = buildStatement(db, '2026-11-01', '2026-11-30', 4)
    assert.equal(april.activities.income.total.ytd, 6500,
      'February is last financial year for an April-start club')
    assert.equal(april.activities.income.total.opening, 2500,
      'opening runs from April, not January')
    assert.equal(april.activities.income.total.period, 4000)
  })
})

test('an April-start club still balances across its year end', () => {
  withDb((db) => {
    deposit(db, '2026-05-01', 30000)
    spend(db, '2026-06-01', 10000)
    deposit(db, '2027-05-01', 5000)     // next financial year

    const after = buildStatement(db, '2027-05-01', '2027-05-31', 4)
    assert.equal(after.balanceSheet.balances, true)
    assert.equal(after.activities.income.total.ytd, 5000, 'the new year starts clean')
    assert.equal(after.balanceSheet.retainedEarnings, 20000,
      "last financial year's surplus moves into equity")
  })
})

// -------------------------------------------------------- opening balances
test('opening balances can be entered, revised, and keep the books balanced', () => {
  withDb((db) => {
    const before = L.getOpeningBalances(db)
    assert.equal(before.asOf, null)
    assert.ok(before.accounts.length >= 2, 'every bank account is offered')
    assert.ok(before.accounts.every((a) => a.cents === 0))

    L.setOpeningBalances(db, '2026-01-01', [
      { account_id: BANK, cents: 1025319 },
      { account_id: 102, cents: 5000 }      // petty cash
    ])

    const saved = L.getOpeningBalances(db)
    assert.equal(saved.asOf, '2026-01-01')
    assert.equal(saved.accounts.find((a) => a.account_id === BANK)!.cents, 1025319)
    assert.equal(L.trialBalance(db).balanced, true)
    assert.deepEqual(L.unbalancedEntries(db), [])

    // revising replaces the entry rather than stacking a second one
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 900000 }])
    assert.equal(L.listEntries(db).filter((e) => e.source === 'opening').length, 1)
    assert.equal(L.getOpeningBalances(db).accounts.find((a) => a.account_id === BANK)!.cents, 900000)
    assert.equal(L.getOpeningBalances(db).accounts.find((a) => a.account_id === 102)!.cents, 0)
    assert.equal(L.trialBalance(db).balanced, true)
  })
})

test('an overdrawn opening balance still balances', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: -25000 }])
    assert.equal(L.trialBalance(db).balanced, true)
    assert.equal(L.register(db, BANK)[0]!.running_cents, -25000)
  })
})

test('clearing every opening balance removes the entry', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 50000 }])
    assert.equal(L.getOpeningBalances(db).entryId !== null, true)

    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 0 }])
    assert.equal(L.getOpeningBalances(db).entryId, null)
    assert.equal(L.listEntries(db).length, 0)
  })
})

test('the opening balance shows up as the first line of the register', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 100000 }])
    deposit(db, '2026-02-01', 5000)

    const rows = L.register(db, BANK)
    assert.equal(rows.length, 2)
    assert.equal(rows[0]!.entry_date, '2026-01-01')
    assert.deepEqual(rows.map((r) => r.running_cents), [100000, 105000])
  })
})

// ---------------------------------------------------------- year on year
test('the comparison lines years up and works out the change', () => {
  withDb((db) => {
    deposit(db, '2025-03-10', 50000)
    spend(db, '2025-04-10', 20000)
    deposit(db, '2026-03-10', 75000)
    spend(db, '2026-04-10', 10000)

    const c = buildComparison(db, '2026-12-31', 1, 3)
    assert.deepEqual(c.years.map((y) => y.label), ['2025', '2026'],
      'an empty 2024 is dropped rather than shown as a collapse')

    assert.deepEqual(c.income.totals, [50000, 75000])
    assert.deepEqual(c.expenses.totals, [20000, 10000])
    assert.deepEqual(c.net, [30000, 65000])

    const dues = c.income.lines.find((l) => l.code === '4000')!
    assert.deepEqual(dues.amounts, [50000, 75000])
    assert.equal(dues.change, 25000)
    assert.equal(Math.round(dues.changePercent!), 50)
  })
})

test('a brand new club still gets one column rather than a blank page', () => {
  withDb((db) => {
    deposit(db, '2026-05-01', 1000)
    const c = buildComparison(db, '2026-12-31', 1, 3)
    assert.equal(c.years.length, 1)
    assert.equal(c.years[0]!.label, '2026')
    assert.deepEqual(c.net, [1000])
  })
})

test('a percentage change from nothing is reported as unknown, not infinity', () => {
  withDb((db) => {
    deposit(db, '2025-03-10', 10000, DUES_SINGLE)
    deposit(db, '2026-03-10', 10000, DUES_SINGLE)
    spend(db, '2026-06-01', 5000, ACCOUNTING)   // no prior-year equivalent

    const c = buildComparison(db, '2026-12-31', 1, 2)
    const acct = c.expenses.lines.find((l) => l.code === '5010')!
    assert.equal(acct.change, 5000)
    assert.equal(acct.changePercent, null, 'dividing by a zero prior year is not a number')
  })
})

test('months line up by position in the financial year, not by calendar month', () => {
  withDb((db) => {
    // April-start club: the first month of the year is April
    deposit(db, '2025-04-15', 10000)
    deposit(db, '2026-04-15', 12000)

    const c = buildComparison(db, '2027-03-31', 4, 2)
    assert.deepEqual(c.years.map((y) => y.from), ['2025-04-01', '2026-04-01'])
    assert.equal(c.monthly[0]!.label, 'Apr', 'the year opens in April')
    assert.deepEqual(c.monthly[0]!.income, [10000, 12000],
      'April compares against April, a year apart')
    assert.deepEqual(c.monthly[1]!.income, [0, 0])
  })
})

test('expenses read as positive in the monthly series', () => {
  withDb((db) => {
    spend(db, '2026-02-10', 25000)
    const c = buildComparison(db, '2026-12-31', 1, 1)
    const feb = c.monthly.find((m) => m.label === 'Feb')!
    assert.equal(feb.expense[0], 25000)
    assert.equal(feb.net[0], -25000)
  })
})
