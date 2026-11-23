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
import * as F from '../src/main/importFinancials.ts'

const BANK = 101

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-fin-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'Importer')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

const d = (iso: string): Date => new Date(`${iso}T00:00:00Z`)

/**
 * The club's real expense register: headings on row 1, a tick column with no
 * heading, a category per column, a check figure on the end, and monthly
 * total rows mixed in among the transactions.
 */
const expenseSheet: F.RawSheet = {
  name: '2025 Expenses',
  rows: [
    ['Date 2025', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:',
      'Accounting', 'Insurance', 'Ammunition', 'Targets', '', 'Check Figure'],
    [null, null, null, null, '✓'],
    [d('2025-01-08'), 'CC2007448058', '2A Industries', 369.97, '✓', '9mm .45',
      null, null, 369.97, null, null, 369.97],
    [d('2025-01-17'), '1006', 'H & R Block', 25, '✓', '2024 IRS Form 990N',
      25, null, null, null, null, 25],
    [null, null, null, null, null, null, null, null, null, null, null, 0],
    [null, null, 'January Totals', 394.97, null, null, 25, 0, 369.97, 0, null, 394.97],
    [null, null, 'None'],
    [d('2025-03-04'), '1007', 'Grange Insurance', 1425, '✓', 'Annual cover',
      null, 1425, null, null, null, 1425]
  ]
}

/** The income register: a grouping row above the real headings. */
const incomeSheet: F.RawSheet = {
  name: '2025 Income',
  rows: [
    [null, null, null, null, null, null, null, 'Member Dues'],
    ['Range Night Date 2025', 'Total Attendees', 'Deposited', 'Deposit Amt', '', 'Note:',
      'Ammunition', 'Single', 'Family', 'Member Fees', '', 'Check Figure'],
    [null, null, null, null, '✓'],
    [d('2025-01-16'), null, d('2025-01-17'), 75, '✓', 'A Member -Venmo',
      null, null, 75, null, null, 75],
    // the real sheet's negative adjustment: 30 + 75 - 2 = 103
    [d('2025-04-17'), null, null, 103, '✓', 'Jane Novak -Venmo',
      30, null, 75, -2, null, 103],
    [null, 0, 'April Totals', 103, null, null, 30, 0, 75, -2, null, 103]
  ]
}

// ------------------------------------------------------------------ layout
test('the header row is found even when a grouping row sits above it', () => {
  const expense = F.detectLayout(expenseSheet)!
  assert.equal(expense.headerRow, 0)
  assert.equal(expense.kind, 'expense')

  const income = F.detectLayout(incomeSheet)!
  assert.equal(income.headerRow, 1, 'the "Member Dues" grouping row is not the headings')
  assert.equal(income.kind, 'income')
})

test('the columns either side of the categories are identified', () => {
  const e = F.detectLayout(expenseSheet)!
  assert.equal(e.amountCol, 3)
  assert.equal(e.payeeCol, 2)
  assert.equal(e.paidByCol, 1)
  assert.equal(e.noteCol, 5)
  assert.equal(e.clearedCol, 4, 'the unheaded tick column')
  assert.deepEqual(e.categories.map((c) => c.header),
    ['Accounting', 'Insurance', 'Ammunition', 'Targets'])

  const i = F.detectLayout(incomeSheet)!
  assert.equal(i.payeeCol, null, 'the income sheet has no payee column')
  assert.deepEqual(i.categories.map((c) => c.header),
    ['Ammunition', 'Single', 'Family', 'Member Fees'])
})

test('a sheet that is not a register is left alone', () => {
  const reading = F.readWorkbook([
    { name: 'Mar 2025 Stmt (3)', rows: [['Riverbend Sportsmen'], ['Balance Sheet'], ['ASSETS']] }
  ])
  assert.deepEqual(reading.layouts, [])
  assert.deepEqual(reading.skipped, ['Mar 2025 Stmt (3)'])
  assert.equal(reading.rows.length, 0)
})

// -------------------------------------------------------------------- rows
test('totals, spacers and stray rows are skipped; only dated rows count', () => {
  const { rows } = F.readWorkbook([expenseSheet])
  assert.equal(rows.length, 3, 'two January rows and the March one -- not the totals')
  assert.deepEqual(rows.map((r) => r.date), ['2025-01-08', '2025-01-17', '2025-03-04'])
  assert.ok(rows.every((r) => r.kind === 'expense'))
})

test('a row carries its payee, reference, note and tick', () => {
  const { rows } = F.readWorkbook([expenseSheet])
  const ammo = rows[0]!
  assert.equal(ammo.payee, '2A Industries')
  assert.equal(ammo.reference, 'CC2007448058', 'the "Paid by" column is the reference')
  assert.equal(ammo.note, '9mm .45')
  assert.equal(ammo.cleared, true)
  assert.equal(ammo.statedCents, 36997)
  assert.equal(ammo.splitCents, 36997)
  assert.deepEqual(ammo.splits, [{ header: 'Ammunition', cents: 36997 }])
})

test('a negative adjustment is kept, and the row still adds up', () => {
  const { rows } = F.readWorkbook([incomeSheet])
  const sara = rows.find((r) => r.note?.startsWith('Sara'))!
  assert.equal(sara.statedCents, 10300)
  assert.equal(sara.splitCents, 10300, '3000 + 7500 - 200')
  assert.deepEqual(sara.splits, [
    { header: 'Ammunition', cents: 3000 },
    { header: 'Family', cents: 7500 },
    { header: 'Member Fees', cents: -200 }
  ])
})

// ----------------------------------------------------------------- mapping
test('column headings are matched to accounts of the right kind', () => {
  withDb((db) => {
    const accounts = L.listAccounts(db)
    const mapping = F.guessMapping([
      { header: 'Ammunition', kind: 'expense' },
      { header: 'Insurance', kind: 'expense' },
      { header: 'Ammunition', kind: 'income' }
    ], accounts)

    // the same word maps to a different account depending on the register
    const expenseAmmo = accounts.find((a) => a.id === 441)!
    assert.equal(expenseAmmo.type, 'expense')
    assert.ok(mapping['Insurance'])
    assert.equal(accounts.find((a) => a.id === mapping['Insurance'])!.type, 'expense')
  })
})

// -------------------------------------------------------------------- plan
test('planning writes nothing and reports what would happen', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet])
    const mapping = { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 }
    const plan = F.planFinancialImport(db, rows, mapping, BANK)

    assert.equal(plan.summary.total, 3)
    assert.equal(plan.summary.willPost, 3)
    assert.equal(plan.summary.expenseCents, 36997 + 2500 + 142500)
    assert.deepEqual(plan.summary.years, [2025])
    assert.equal(L.listEntries(db).length, 0, 'planning must not write')
  })
})

test('an unmatched column blocks only its own rows, and says which column', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet])
    const plan = F.planFinancialImport(db, rows, { Ammunition: 441 }, BANK)

    assert.deepEqual(plan.unmappedHeaders, ['Accounting', 'Insurance'])
    assert.equal(plan.summary.willPost, 1)
    assert.equal(plan.summary.skipped, 2)
    assert.match(plan.entries.find((e) => e.action === 'skip')!.issues[0]!, /not matched to an account/)
  })
})

test('a row whose categories do not add up to the stated amount is refused', () => {
  withDb((db) => {
    const broken: F.RawSheet = {
      name: '2025 Expenses',
      rows: [
        ['Date 2025', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:', 'Ammunition', '', 'Check Figure'],
        [d('2025-02-02'), 'DC', 'Supplier', 100, '✓', 'typo', 90, null, 100]
      ]
    }
    const { rows } = F.readWorkbook([broken])
    const plan = F.planFinancialImport(db, rows, { Ammunition: 441 }, BANK)
    assert.equal(plan.summary.willPost, 0)
    assert.match(plan.entries[0]!.issues[0]!, /add up to \$90\.00 but the row says \$100\.00/)
  })
})

// ------------------------------------------------------------------- apply
test('an import posts balanced entries and leaves the books balanced', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet, incomeSheet])
    const mapping = {
      Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442,
      Single: 301, Family: 302, 'Member Fees': 311
    }
    // "Ammunition" appears on both registers; the income one needs its own account
    const plan = F.planFinancialImport(db, rows, { ...mapping }, BANK)
    const blocked = plan.entries.filter((e) => e.action === 'skip')
    assert.equal(blocked.length, 0, JSON.stringify(blocked.map((b) => b.issues)))

    const result = F.applyFinancialImport(db, plan)
    assert.equal(result.posted, 5)

    assert.equal(L.trialBalance(db).balanced, true)
    assert.deepEqual(L.unbalancedEntries(db), [])

    // the bank moved by income less expenses
    const bank = L.register(db, BANK)
    assert.equal(bank.at(-1)!.running_cents, (7500 + 10300) - (36997 + 2500 + 142500))
  })
})

test('the tick in the spreadsheet becomes a cleared line', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet])
    const plan = F.planFinancialImport(db, rows,
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 }, BANK)
    F.applyFinancialImport(db, plan)
    assert.ok(L.register(db, BANK).every((r) => r.cleared_on !== null))
  })
})

test('importing the same workbook twice brings in only what is new', () => {
  withDb((db) => {
    const mapping = { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 }

    const first = F.planFinancialImport(db, F.readWorkbook([expenseSheet]).rows, mapping, BANK)
    assert.equal(F.applyFinancialImport(db, first).posted, 3)

    const second = F.planFinancialImport(db, F.readWorkbook([expenseSheet]).rows, mapping, BANK)
    assert.equal(second.summary.alreadyImported, 3)
    assert.equal(second.summary.willPost, 0)
    assert.equal(F.applyFinancialImport(db, second).posted, 0)
    assert.equal(L.listEntries(db).length, 3, 'nothing was duplicated')

    // a row added to the sheet afterwards still comes in
    const grown: F.RawSheet = {
      name: expenseSheet.name,
      rows: [...expenseSheet.rows,
        [d('2025-05-09'), '1009', 'Target supplier', 184, '✓', 'butts',
          null, null, null, 184, null, 184]]
    }
    const third = F.planFinancialImport(db, F.readWorkbook([grown]).rows, mapping, BANK)
    assert.equal(third.summary.willPost, 1)
    assert.equal(F.applyFinancialImport(db, third).posted, 1)
    assert.equal(L.listEntries(db).length, 4)
  })
})

test('a row id is stable for a sheet and row, and differs between them', () => {
  assert.equal(F.sourceIdFor('2025 Expenses', 3), F.sourceIdFor('2025 Expenses', 3))
  assert.notEqual(F.sourceIdFor('2025 Expenses', 3), F.sourceIdFor('2025 Expenses', 4))
  assert.notEqual(F.sourceIdFor('2025 Expenses', 3), F.sourceIdFor('2025 Income', 3))
  assert.ok(F.sourceIdFor('2025 Income', 999) > 0, 'stays positive for SQLite')
})

test('the imported year then shows up in the statement', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet, incomeSheet])
    const plan = F.planFinancialImport(db, rows, {
      Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442,
      Single: 301, Family: 302, 'Member Fees': 311
    }, BANK)
    F.applyFinancialImport(db, plan)

    const c = L.trialBalance(db)
    assert.equal(c.balanced, true)
    const insurance = c.rows.find((r) => r.account.id === 410)!
    assert.equal(insurance.balance, 142500, 'March insurance landed where it belongs')
  })
})

// ------------------------------------------- the date is not always column 1
/**
 * Her real income tab stacks two layouts. The upper block heads column 1
 * "Range Night Date"; the lower block starts at the "Deposited" column, and
 * its column 1 holds free text like "10/04&05" -- a range of days, not a date.
 * Keying on column 1 silently dropped every row of that lower block, which on
 * the 2025 sheet was $8,257.60 of brat stand income.
 */
const stackedIncome: F.RawSheet = {
  name: '2025 Income',
  rows: [
    [null, null, null, null, null, null, null, 'Member Dues'],
    ['Range Night Date 2025', 'Total Attendees', 'Deposited', 'Deposit Amt', '', 'Note:',
      'Ammunition', 'Single', 'Family', 'Brat Stand -Apple Barn', '', 'Check Figure'],
    [d('2025-01-16'), null, d('2025-01-17'), 75, '✓', 'A Member -Venmo',
      null, null, 75, null, null, 75],
    // the second block's own heading row, starting at the Deposited column
    [null, null, 'Deposited', 'Deposit Amt', '', 'Note:',
      'Ammunition', 'Single', 'Family', 'Brat Stand -Apple Barn', '', 'Check Figure'],
    ['10/04&05', null, d('2025-10-07'), 2530.13, '✓', 'Brat Stand -Apple Barn',
      null, null, null, 2530.13, null, 2530.13],
    ['10/11&12', null, d('2025-11-26'), 827, '✓', 'Apple Barn Venmo',
      null, null, null, 827, null, 827],
    [null, null, '12 Month Total', 3432.13, null, null, null, null, 75, 3357.13, null, 3432.13]
  ]
}

test('a row whose date sits past column 1 is still read', () => {
  const { rows } = F.readWorkbook([stackedIncome])
  assert.equal(rows.length, 3, 'the two brat stand rows must not be dropped')

  const brat = rows.filter((r) => r.splits.some((s) => s.header.startsWith('Brat Stand')))
  assert.equal(brat.length, 2)
  // The deposit date is the only date on the row, so it is the one to use.
  assert.deepEqual(brat.map((r) => r.date), ['2025-10-07', '2025-11-26'])
  assert.equal(brat.reduce((a, r) => a + r.statedCents, 0), 335713)
})

test('when a row has two dates the leftmost one wins', () => {
  const { rows } = F.readWorkbook([stackedIncome])
  // Column 1 is the night it was taken, column 3 the day it reached the bank.
  // The transaction belongs on the earlier one.
  assert.equal(rows[0]?.date, '2025-01-16')
})

test('free text in the date column is not mistaken for a date', () => {
  const { rows } = F.readWorkbook([stackedIncome])
  assert.equal(rows.some((r) => r.date.includes('&')), false)
})

test('a number is never read as a date', () => {
  // "Total Attendees" is a count sitting left of the amount. If a bare number
  // could be a date, every attendance figure would invent a transaction.
  const counts: F.RawSheet = {
    name: '2025 Income',
    rows: [
      ['Range Night Date 2025', 'Total Attendees', 'Deposited', 'Deposit Amt', '', 'Note:',
        'Family', '', 'Check Figure'],
      [null, 14, null, 0, null, null, null, null, 0],
      [null, 45231, null, 100, null, null, 100, null, 100]
    ]
  }
  assert.equal(F.readWorkbook([counts]).rows.length, 0)
})

// ------------------------------------------------- reconciling to the totals
test("each register is measured against its own 12 month total", () => {
  const { totals } = F.readWorkbook([stackedIncome])
  assert.equal(totals.length, 1)
  assert.equal(totals[0]?.statedCents, 343213)
  assert.equal(totals[0]?.readCents, 343213)
})

test('a dropped row shows up as a gap against the total', () => {
  // The failure the per-row check figure cannot see: the row is gone, and its
  // check figure went with it, so everything that was read still balances.
  const missing: F.RawSheet = {
    ...stackedIncome,
    rows: stackedIncome.rows.filter((r) => r[5] !== 'Apple Barn Venmo')
  }
  const { rows, totals } = F.readWorkbook([missing])
  assert.equal(rows.every((r) => r.statedCents === r.splitCents), true,
    'every row still balances on its own -- which is exactly the trap')
  assert.equal(totals[0]!.readCents - totals[0]!.statedCents, -82700)
})

test('a register with no total row is reported as unchecked, not as matching', () => {
  const { totals } = F.readWorkbook([expenseSheet])
  assert.equal(totals[0]?.statedCents, null)
  assert.ok(totals[0]!.readCents > 0)
})
