// Several months side by side: the report between a monthly statement and a
// year-on-year page.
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
import { buildMonthsReport, buildStatement } from '../src/main/reports.ts'

const BANK = 101

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-months-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'months test')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

const income = (db: DB, date: string, cents: number): void => {
  L.postEntry(db, { entry_date: date, memo: 'in', lines: [
    { account_id: BANK, debit_cents: cents }, { account_id: 302, credit_cents: cents }] })
}
const spend = (db: DB, date: string, cents: number): void => {
  L.postEntry(db, { entry_date: date, memo: 'out', lines: [
    { account_id: 401, debit_cents: cents }, { account_id: BANK, credit_cents: cents }] })
}

test('three months come back in order, oldest first', () => {
  withDb((db) => {
    const r = buildMonthsReport(db, '2026-09', 3)
    assert.deepEqual(r.months.map((m) => m.key), ['2026-07', '2026-08', '2026-09'])
    assert.deepEqual(r.months.map((m) => m.short), ['Jul', 'Aug', 'Sep'])
    assert.equal(r.months[0]?.from, '2026-07-01')
    assert.equal(r.months[0]?.to, '2026-07-31')
    assert.equal(r.months[2]?.label, 'September 2026')
  })
})

test('a window ends on the real last day of its month', () => {
  withDb((db) => {
    assert.equal(buildMonthsReport(db, '2026-02', 1).months[0]?.to, '2026-02-28')
    // 2028 is a leap year, and getting this wrong loses a day of transactions.
    assert.equal(buildMonthsReport(db, '2028-02', 1).months[0]?.to, '2028-02-29')
    assert.equal(buildMonthsReport(db, '2026-04', 1).months[0]?.to, '2026-04-30')
    assert.equal(buildMonthsReport(db, '2026-12', 1).months[0]?.to, '2026-12-31')
  })
})

test('counting back crosses a year end', () => {
  withDb((db) => {
    const r = buildMonthsReport(db, '2027-01', 3)
    assert.deepEqual(r.months.map((m) => m.key), ['2026-11', '2026-12', '2027-01'])
  })
})

test('each month holds only its own figures', () => {
  withDb((db) => {
    income(db, '2026-07-10', 10000)
    income(db, '2026-08-10', 20000)
    spend(db, '2026-08-20', 5000)
    income(db, '2026-09-10', 30000)

    const r = buildMonthsReport(db, '2026-09', 3)
    assert.deepEqual(r.income.totals, [10000, 20000, 30000])
    assert.deepEqual(r.expenses.totals, [0, 5000, 0])
    assert.deepEqual(r.net, [10000, 15000, 30000])
  })
})

test('the quarter adds up to its months', () => {
  withDb((db) => {
    income(db, '2026-07-10', 10000)
    income(db, '2026-08-10', 20000)
    spend(db, '2026-08-20', 5000)
    income(db, '2026-09-10', 30000)

    const r = buildMonthsReport(db, '2026-09', 3)
    assert.equal(r.totals.income, 60000)
    assert.equal(r.totals.expense, 5000)
    assert.equal(r.totals.net, 55000)
    assert.equal(r.totals.net, r.net.reduce((a, v) => a + v, 0))
  })
})

test('the bank line is a running balance, not a monthly movement', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 100000 }])
    income(db, '2026-07-10', 10000)
    spend(db, '2026-08-20', 5000)

    const r = buildMonthsReport(db, '2026-09', 3)
    // Opening 1,000 + 100 in July, less 50 in August, nothing in September.
    assert.deepEqual(r.closingBank, [110000, 105000, 105000])
  })
})

test('a month total matches the monthly statement for the same month', () => {
  withDb((db) => {
    income(db, '2026-08-10', 20000)
    spend(db, '2026-08-20', 5000)

    const months = buildMonthsReport(db, '2026-09', 3)
    const stmt = buildStatement(db, '2026-08-01', '2026-08-31')
    // The two reports walk the same tree; a figure that differs between them
    // would send a treasurer hunting for a transaction that does not exist.
    assert.equal(months.income.totals[1], stmt.activities.income.total.period)
    assert.equal(months.expenses.totals[1], stmt.activities.expenses.total.period)
    assert.equal(months.net[1], stmt.activities.net.period)
  })
})

test('asking for more months than exist is still safe', () => {
  withDb((db) => {
    income(db, '2026-09-10', 30000)
    const r = buildMonthsReport(db, '2026-09', 12)
    assert.equal(r.months.length, 12)
    assert.equal(r.months[0]?.key, '2025-10')
    assert.equal(r.totals.income, 30000)
  })
})

test('a silly count is clamped rather than refused', () => {
  withDb((db) => {
    assert.equal(buildMonthsReport(db, '2026-09', 0).months.length, 1)
    assert.equal(buildMonthsReport(db, '2026-09', -5).months.length, 1)
    assert.equal(buildMonthsReport(db, '2026-09', 999).months.length, 24)
  })
})
