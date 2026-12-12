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
 * A mapping keyed the way the importer wants it: by register *and* column.
 * "Ammunition" is on both registers and the two are different accounts --
 * 441 is ammunition bought, 331 is ammunition sold.
 */
const mapOf = (
  expense: Record<string, number> = {},
  income: Record<string, number> = {}
): F.CategoryMapping => {
  const out: F.CategoryMapping = {}
  for (const [h, id] of Object.entries(expense)) out[F.categoryKey('expense', h)] = id
  for (const [h, id] of Object.entries(income)) out[F.categoryKey('income', h)] = id
  return out
}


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
    [d('2025-04-17'), null, null, 103, '✓', 'B Member -Venmo',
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
    { name: 'Mar 2025 Stmt (3)', rows: [['A Club'], ['Balance Sheet'], ['ASSETS']] }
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
  const adjusted = rows.find((r) => r.note?.startsWith('B Member'))!
  assert.equal(adjusted.statedCents, 10300)
  assert.equal(adjusted.splitCents, 10300, '3000 + 7500 - 200')
  assert.deepEqual(adjusted.splits, [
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

    // The same word maps to a different account depending on the register --
    // and the key has to keep them apart, or one overwrites the other.
    const sold = mapping[F.categoryKey('income', 'Ammunition')]
    const bought = mapping[F.categoryKey('expense', 'Ammunition')]
    assert.ok(sold && bought)
    assert.notEqual(sold, bought)
    assert.equal(accounts.find((a) => a.id === sold)!.type, 'revenue')
    assert.equal(accounts.find((a) => a.id === bought)!.type, 'expense')

    const insurance = mapping[F.categoryKey('expense', 'Insurance')]
    assert.ok(insurance)
    assert.equal(accounts.find((a) => a.id === insurance)!.type, 'expense')
  })
})

// -------------------------------------------------------------------- plan
test('planning writes nothing and reports what would happen', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet])
    const mapping = mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 })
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
    const plan = F.planFinancialImport(db, rows, mapOf({ Ammunition: 441 }), BANK)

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
    const plan = F.planFinancialImport(db, rows, mapOf({ Ammunition: 441 }), BANK)
    assert.equal(plan.summary.willPost, 0)
    assert.match(plan.entries[0]!.issues[0]!, /add up to \$90\.00 but the row says \$100\.00/)
  })
})

// ------------------------------------------------------------------- apply
test('an import posts balanced entries and leaves the books balanced', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([expenseSheet, incomeSheet])
    // "Ammunition" is on both registers and the two are different accounts.
    const mapping = mapOf(
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
      { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 })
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
      mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 }), BANK)
    F.applyFinancialImport(db, plan)
    assert.ok(L.register(db, BANK).every((r) => r.cleared_on !== null))
  })
})

test('importing the same workbook twice brings in only what is new', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 })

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
    const plan = F.planFinancialImport(db, rows, mapOf(
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
      { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 }), BANK)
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

// --------------------------------------------- several years, several files
/** Each of her workbooks holds one year's registers. These are two of them. */
const year2024: F.RawSheet = {
  name: '2024 Expenses',
  rows: [
    ['Date 2024', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:', 'Accounting', '', 'Check Figure'],
    [d('2024-02-01'), '990', 'H & R Block', 25, '✓', '', 25, null, 25]
  ]
}
const year2025: F.RawSheet = {
  name: '2025 Expenses',
  rows: [
    ['Date 2025', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:', 'Accounting', '', 'Check Figure'],
    [d('2025-02-02'), '991', 'H & R Block', 40, '✓', '', 40, null, 40]
  ]
}

test('two years in one workbook both come in', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([year2024, year2025])
    const plan = F.planFinancialImport(db, rows, mapOf({ Accounting: 401 }), BANK)
    assert.equal(plan.summary.willPost, 2)
    assert.deepEqual(plan.summary.years, [2024, 2025])
  })
})

test('two years in separate files do not collide', () => {
  withDb((db) => {
    // Both rows sit at row 2 of their own tab. The key is the tab name as well
    // as the row, so the second file is not mistaken for a repeat of the first.
    const mapping = mapOf({ Accounting: 401 })
    const first = F.planFinancialImport(db, F.readWorkbook([year2024]).rows, mapping, BANK)
    F.applyFinancialImport(db, first)

    const second = F.planFinancialImport(db, F.readWorkbook([year2025]).rows, mapping, BANK)
    assert.equal(second.summary.willPost, 1, 'the 2025 file must not look already-imported')
    assert.equal(second.summary.alreadyImported, 0)

    F.applyFinancialImport(db, second)
    assert.equal(L.listEntries(db).length, 2)
  })
})

test('importing the same file twice changes nothing the second time', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401 })
    const rows = F.readWorkbook([year2025]).rows
    F.applyFinancialImport(db, F.planFinancialImport(db, rows, mapping, BANK))

    const again = F.planFinancialImport(db, rows, mapping, BANK)
    assert.equal(again.summary.willPost, 0)
    assert.equal(again.summary.willUpdate, 0)
    assert.equal(again.summary.alreadyImported, 1)

    F.applyFinancialImport(db, again)
    assert.equal(L.listEntries(db).length, 1, 'no duplicate')
  })
})

// --------------------------------------------- a row edited after importing
test('a figure corrected in the spreadsheet is noticed and replaces the entry', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401 })
    F.applyFinancialImport(db,
      F.planFinancialImport(db, F.readWorkbook([year2025]).rows, mapping, BANK))

    // She finds the cheque was $45, not $40, and fixes it in Excel.
    const corrected: F.RawSheet = {
      ...year2025,
      rows: [year2025.rows[0]!,
        [d('2025-02-02'), '991', 'H & R Block', 45, '✓', '', 45, null, 45]]
    }
    const plan = F.planFinancialImport(db, F.readWorkbook([corrected]).rows, mapping, BANK)
    assert.equal(plan.summary.willUpdate, 1)
    assert.equal(plan.summary.alreadyImported, 0)
    assert.match(plan.entries[0]!.issues.join(' '), /changed in the spreadsheet/)

    const result = F.applyFinancialImport(db, plan)
    assert.equal(result.updated, 1)
    assert.equal(result.posted, 0)

    // One live entry, carrying the corrected figure.
    const live = L.listEntries(db)
    assert.equal(live.length, 1)
    const entry = L.getEntry(db, live[0]!.id)!
    assert.equal(entry.lines.reduce((a, l) => a + (l.debit_cents ?? 0), 0), 4500)
  })
})

test('the superseded figures stay in the ledger history', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401 })
    F.applyFinancialImport(db,
      F.planFinancialImport(db, F.readWorkbook([year2025]).rows, mapping, BANK))
    const corrected: F.RawSheet = {
      ...year2025,
      rows: [year2025.rows[0]!,
        [d('2025-02-02'), '991', 'H & R Block', 45, '✓', '', 45, null, 45]]
    }
    F.applyFinancialImport(db,
      F.planFinancialImport(db, F.readWorkbook([corrected]).rows, mapping, BANK))

    // Voided, not erased -- a book of record owes an answer to "why did this
    // number move?", and the old entry is that answer.
    const all = db.prepare(
      "SELECT deleted_at FROM journal_entry WHERE source = 'import'"
    ).all() as Array<{ deleted_at: string | null }>
    assert.equal(all.length, 2)
    assert.equal(all.filter((r) => r.deleted_at !== null).length, 1)
  })
})

test('a re-import after the correction settles down again', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401 })
    const corrected: F.RawSheet = {
      ...year2025,
      rows: [year2025.rows[0]!,
        [d('2025-02-02'), '991', 'H & R Block', 45, '✓', '', 45, null, 45]]
    }
    F.applyFinancialImport(db,
      F.planFinancialImport(db, F.readWorkbook([year2025]).rows, mapping, BANK))
    F.applyFinancialImport(db,
      F.planFinancialImport(db, F.readWorkbook([corrected]).rows, mapping, BANK))

    const third = F.planFinancialImport(db, F.readWorkbook([corrected]).rows, mapping, BANK)
    assert.equal(third.summary.willUpdate, 0, 'nothing has changed since last time')
    assert.equal(third.summary.alreadyImported, 1)
  })
})

test('a row imported before fingerprints existed is left alone, not rewritten', () => {
  withDb((db) => {
    const mapping = mapOf({ Accounting: 401 })
    const rows = F.readWorkbook([year2025]).rows
    F.applyFinancialImport(db, F.planFinancialImport(db, rows, mapping, BANK))
    // Simulate an entry from the older version of the app.
    db.prepare("UPDATE journal_entry SET source_fingerprint = NULL WHERE source = 'import'").run()

    const plan = F.planFinancialImport(db, rows, mapping, BANK)
    assert.equal(plan.summary.willUpdate, 0)
    assert.equal(plan.summary.alreadyImported, 1)
  })
})

test('a column name on both registers does not send money to one account', () => {
  withDb((db) => {
    // The club sells ammunition and buys it, and her register has an
    // "Ammunition" column on both tabs. Keyed by name alone, one mapping
    // served both: the $369.97 purchase posted against the ammunition
    // *income* account, so income read negative while expenses came up
    // short by the same amount and the net stayed right -- the balance
    // check passed and nothing looked wrong.
    const { rows } = F.readWorkbook([expenseSheet, incomeSheet])
    const plan = F.planFinancialImport(db, rows, mapOf(
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
      { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 }), BANK)
    F.applyFinancialImport(db, plan)

    const totalFor = (id: number): number => (db.prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) n
         FROM journal_line jl
         JOIN journal_entry je ON je.id = jl.entry_id AND je.deleted_at IS NULL
        WHERE jl.account_id = ?`
    ).get(id) as { n: number }).n

    assert.equal(totalFor(441), 36997, 'ammunition bought is an expense')
    assert.equal(totalFor(331), -3000, 'ammunition sold is income, on its own account')
  })
})

// ------------------------------------------- upgrading over an older import
/**
 * Her actual situation: she imported with the version that dropped every
 * income row whose date was not in column 1, so the books hold the expenses
 * and none of the income. The question is whether upgrading means starting
 * the club again.
 */
function importedWithTheOldVersion(db: DB): void {
  // The old reader only ever saw the expense register.
  const mapping = mapOf(
    { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
    { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 })
  F.applyFinancialImport(db, F.planFinancialImport(db,
    F.readWorkbook([expenseSheet]).rows, mapping, BANK))
  // That version knew nothing about fingerprints.
  db.prepare("UPDATE journal_entry SET source_fingerprint = NULL WHERE source = 'import'").run()
}

test('upgrading adds the income it missed and leaves the expenses alone', () => {
  withDb((db) => {
    importedWithTheOldVersion(db)
    const before = L.listEntries(db).length
    assert.equal(before, 3)

    const mapping = mapOf(
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
      { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 })
    const plan = F.planFinancialImport(db,
      F.readWorkbook([expenseSheet, incomeSheet]).rows, mapping, BANK)

    // The expenses are recognised as the same entries, not re-posted.
    assert.equal(plan.summary.alreadyImported, 3)
    assert.equal(plan.summary.willUpdate, 0)
    assert.equal(plan.summary.willPost, 2, 'the two income rows that were never read')

    const result = F.applyFinancialImport(db, plan)
    assert.equal(result.posted, 2)
    assert.equal(result.updated, 0)
    assert.equal(L.listEntries(db).length, 5, 'no duplicates of the expenses')
    assert.equal(L.trialBalance(db).balanced, true)
  })
})

test('an older entry that posted to the wrong account is offered as a correction', () => {
  withDb((db) => {
    importedWithTheOldVersion(db)
    // The collision the old version had: ammunition bought, posted to the
    // ammunition *income* account. With no fingerprint to compare, the entry
    // itself has to be looked at.
    const wrong = db.prepare(
      `SELECT jl.id FROM journal_line jl
         JOIN journal_entry je ON je.id = jl.entry_id
        WHERE jl.account_id = 441`
    ).get() as { id: number }
    db.prepare('UPDATE journal_line SET account_id = 331 WHERE id = ?').run(wrong.id)

    const mapping = mapOf(
      { Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 },
      { Ammunition: 331, Single: 301, Family: 302, 'Member Fees': 311 })
    const plan = F.planFinancialImport(db,
      F.readWorkbook([expenseSheet]).rows, mapping, BANK)

    assert.equal(plan.summary.willUpdate, 1)
    assert.equal(plan.summary.alreadyImported, 2)

    F.applyFinancialImport(db, plan)
    const back = (db.prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) n FROM journal_line jl
         JOIN journal_entry je ON je.id = jl.entry_id AND je.deleted_at IS NULL
        WHERE jl.account_id = 441`
    ).get() as { n: number }).n
    assert.equal(back, 36997, 'the purchase is back on the expense account')
  })
})

test('an unchanged older import is not churned through the ledger', () => {
  withDb((db) => {
    importedWithTheOldVersion(db)
    const mapping = mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 })
    const plan = F.planFinancialImport(db, F.readWorkbook([expenseSheet]).rows, mapping, BANK)

    // Nothing has actually changed, so nothing should be voided and re-posted
    // just because the fingerprint column is empty.
    assert.equal(plan.summary.willUpdate, 0)
    assert.equal(plan.summary.alreadyImported, 3)
    F.applyFinancialImport(db, plan)
    const voided = (db.prepare(
      "SELECT COUNT(*) c FROM journal_entry WHERE deleted_at IS NOT NULL"
    ).get() as { c: number }).c
    assert.equal(voided, 0)
  })
})

// ------------------------------------------ fixing a mapping chosen wrongly
test('re-importing with a column pointed somewhere else moves the money', () => {
  withDb((db) => {
    const rows = F.readWorkbook([expenseSheet]).rows
    // Accounting went to Insurance by mistake.
    F.applyFinancialImport(db, F.planFinancialImport(db, rows,
      mapOf({ Accounting: 410, Insurance: 410, Ammunition: 441, Targets: 442 }), BANK))

    const plan = F.planFinancialImport(db, rows,
      mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 }), BANK)

    // The spreadsheet row has not changed at all, so the fingerprint matches.
    // Only looking at where it actually posted catches this.
    assert.equal(plan.summary.willUpdate, 1)
    assert.match(plan.entries.find((e) => e.action === 'changed')!.issues.join(' '),
      /different account/)

    F.applyFinancialImport(db, plan)
    const on = (id: number): number => (db.prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) n FROM journal_line jl
         JOIN journal_entry je ON je.id = jl.entry_id AND je.deleted_at IS NULL
        WHERE jl.account_id = ?`).get(id) as { n: number }).n
    assert.equal(on(401), 2500, 'accounting is on the accounting account now')
    assert.equal(on(410), 142500, 'and insurance is untouched')
  })
})

test('re-importing against a different bank account moves the bank side too', () => {
  withDb((db) => {
    const other = L.listAccounts(db).find((a) => a.is_bank === 1 && a.id !== BANK)!
    const rows = F.readWorkbook([expenseSheet]).rows
    const mapping = mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 })

    F.applyFinancialImport(db, F.planFinancialImport(db, rows, mapping, other.id))
    const plan = F.planFinancialImport(db, rows, mapping, BANK)
    assert.equal(plan.summary.willUpdate, 3, 'every row changes which account it came out of')

    F.applyFinancialImport(db, plan)
    const closing = (acc: number): number => {
      const reg = L.register(db, acc)
      return reg.length ? reg[reg.length - 1]!.running_cents : 0
    }
    assert.equal(closing(other.id), 0, 'the wrong account is emptied')
    assert.equal(closing(BANK), -(36997 + 2500 + 142500))
  })
})

test('a mapping left exactly as it was is still not churned', () => {
  withDb((db) => {
    const rows = F.readWorkbook([expenseSheet]).rows
    const mapping = mapOf({ Accounting: 401, Insurance: 410, Ammunition: 441, Targets: 442 })
    F.applyFinancialImport(db, F.planFinancialImport(db, rows, mapping, BANK))

    const plan = F.planFinancialImport(db, rows, mapping, BANK)
    assert.equal(plan.summary.willUpdate, 0)
    assert.equal(plan.summary.alreadyImported, 3)
  })
})

// ------------------------------------------- a row that carries on the one above
/**
 * Her 2024 register writes a second cheque to the same payee on the same day
 * as a continuation: next cheque number, no date. A person reads the date off
 * the line above. Requiring one dropped $1.43 of bank charges and left the
 * register $1.43 short of its own total.
 */
const continuation: F.RawSheet = {
  name: '2024 Expenses',
  rows: [
    ['Date 2024', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:',
      'Furniture', 'Service Charges', '', 'Check Figure'],
    [d('2024-11-22'), 1004, 'Elan Financial Services', 1544.60, '✓', 'CC Purchases',
      262.70, 1281.90, null, 1544.60],
    [null, 1005, 'Elan Financial Services', 1.43, '✓', 'CC Purchases',
      null, 1.43, null, 1.43],
    [null, null, 'November Totals', 1546.03, null, null, 262.70, 1283.33, null, 1546.03],
    [null, null, '12 Month Total', 1546.03, null, null, 262.70, 1283.33, null, 1546.03]
  ]
}

test('a row with no date takes the date of the row above it', () => {
  const { rows } = F.readWorkbook([continuation])
  assert.equal(rows.length, 2, 'the continuation row must not be dropped')
  assert.deepEqual(rows.map((r) => r.date), ['2024-11-22', '2024-11-22'])
  assert.equal(rows[1]?.statedCents, 143)
  assert.equal(rows[1]?.dateInherited, true)
  assert.equal(rows[0]?.dateInherited, false)
})

test('carrying the date down does not let a totals row in', () => {
  // Totals rows carry an amount and category figures just like a transaction,
  // and used to be told apart only by having no date. Importing one doubles
  // a month.
  const { rows, totals } = F.readWorkbook([continuation])
  assert.equal(rows.some((r) => /total/i.test(String(r.payee ?? ''))), false)
  assert.equal(totals[0]?.statedCents, 154603)
  assert.equal(totals[0]?.readCents, 154603, 'reads its own total exactly')
})

test('the inherited date is reported, not applied silently', () => {
  withDb((db) => {
    const { rows } = F.readWorkbook([continuation])
    const plan = F.planFinancialImport(db, rows,
      mapOf({ Furniture: 460, 'Service Charges': 480 }), BANK)
    const carried = plan.entries.find((e) => e.excelRow === 3)!
    assert.match(carried.issues.join(' '), /no date in the spreadsheet/)
    assert.match(carried.issues.join(' '), /2024-11-22/)
    assert.equal(carried.action, 'post', 'reported, but not held back')
  })
})

test('a dateless row before any date at all is left alone', () => {
  // Nothing above it to inherit from, so there is no date to guess.
  const stray: F.RawSheet = {
    name: '2024 Expenses',
    rows: [
      ['Date 2024', 'Paid by', 'Payee', 'Amt Paid', '', 'Note:',
        'Service Charges', '', 'Check Figure'],
      [null, 999, 'Orphan', 5, '✓', '', 5, null, 5],
      [d('2024-03-01'), 1000, 'Real one', 7, '✓', '', 7, null, 7]
    ]
  }
  const { rows } = F.readWorkbook([stray])
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.payee, 'Real one')
})

test('a monthly total is still kept out when every row around it has a date', () => {
  const { rows } = F.readWorkbook([expenseSheet])
  assert.equal(rows.some((r) => /total/i.test(String(r.payee ?? ''))), false)
  assert.equal(rows.length, 3)
})
