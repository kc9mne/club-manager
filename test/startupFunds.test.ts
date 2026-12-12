// A change float taken out to give change at an event. It is club money in a
// cash box for an afternoon, not income and not an expense -- and getting
// that wrong moves the non-member income percentage, which is a tax test.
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
import { buildStatement, nonMemberIncome } from '../src/main/reports.ts'

const BANK = 101
const FLOAT = 105      // Event Startup Funds
const BRAT = 341       // Food Stand, under Special Events Income

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-float-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'float test')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

/** $300 out of the bank the morning of the event. */
const takeFloat = (db: DB, date: string, cents: number): void => {
  L.postEntry(db, { entry_date: date, memo: 'Startup funds for the brat stand', lines: [
    { account_id: FLOAT, debit_cents: cents }, { account_id: BANK, credit_cents: cents }] })
}

/** The deposit afterwards: takings plus the float coming home. */
const depositTakings = (db: DB, date: string, takings: number, floatBack: number): void => {
  L.postEntry(db, { entry_date: date, memo: 'Brat stand deposit', lines: [
    { account_id: BANK, debit_cents: takings + floatBack },
    { account_id: BRAT, credit_cents: takings },
    { account_id: FLOAT, credit_cents: floatBack }] })
}

test('the float is set up as an asset, not an expense', () => {
  withDb((db) => {
    const a = L.listAccounts(db).find((x) => x.id === FLOAT)!
    assert.equal(a.name, 'Event Startup Funds')
    assert.equal(a.type, 'asset', 'club money, not a cost')
    assert.equal(a.startup_funds, 1)
    assert.equal(a.is_bank, 0, 'it is not a bank account to reconcile')
  })
})

test('taking the float out is not an expense', () => {
  withDb((db) => {
    takeFloat(db, '2026-10-04', 30000)
    const s = buildStatement(db, '2026-10-01', '2026-10-31')
    assert.equal(s.activities.expenses.total.period, 0, 'nothing was spent')
    assert.equal(s.activities.income.total.period, 0)
    assert.equal(s.balanceSheet.balances, true)
  })
})

test('the float shows on the balance sheet while it is out', () => {
  withDb((db) => {
    takeFloat(db, '2026-10-04', 30000)
    const s = buildStatement(db, '2026-10-01', '2026-10-31')
    const line = s.balanceSheet.assets.lines.find((l) => l.startupFunds)
    assert.ok(line, 'it is club money and has to be somewhere')
    assert.equal(line.closing, 30000)
  })
})

test('the deposit cancels it, and income is the takings alone', () => {
  withDb((db) => {
    takeFloat(db, '2026-10-04', 30000)
    depositTakings(db, '2026-10-06', 800000, 30000)

    const s = buildStatement(db, '2026-10-01', '2026-10-31')
    assert.equal(s.activities.income.total.period, 800000, 'not 8,300')
    const line = s.balanceSheet.assets.lines.find((l) => l.startupFunds)
    assert.equal(line?.closing ?? 0, 0, 'the float came home')
    assert.equal(s.balanceSheet.balances, true)
  })
})

test('the bank moves exactly as the statement will show it', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2026-01-01', [{ account_id: BANK, cents: 100000 }])
    takeFloat(db, '2026-10-04', 30000)
    depositTakings(db, '2026-10-06', 800000, 30000)

    const reg = L.register(db, BANK)
    // Opening 1,000, less the 300 float, plus the 8,300 gross deposit.
    assert.deepEqual(reg.map((r) => r.running_cents), [100000, 70000, 900000])
  })
})

test('running the float through an expense line would overstate both sides', () => {
  withDb((db) => {
    // What she has been doing: the float out as "Reimbursable", the whole
    // 8,300 in as income. The bottom line comes out right, which is why it
    // goes unnoticed, but income and expenses are each 300 too big.
    L.postEntry(db, { entry_date: '2026-10-04', memo: 'float as an expense', lines: [
      { account_id: 490, debit_cents: 30000 }, { account_id: BANK, credit_cents: 30000 }] })
    L.postEntry(db, { entry_date: '2026-10-06', memo: 'gross deposit', lines: [
      { account_id: BANK, debit_cents: 830000 }, { account_id: BRAT, credit_cents: 830000 }] })

    const s = buildStatement(db, '2026-10-01', '2026-10-31')
    assert.equal(s.activities.income.total.period, 830000, 'overstated by the float')
    assert.equal(s.activities.expenses.total.period, 30000, 'and so are the costs')
    assert.equal(s.activities.net.period, 800000, 'while the net looks fine')
  })
})

test('the float never counts towards the non-member income test', () => {
  withDb((db) => {
    // The 35% test is a percentage of income, so anything wrongly counted as
    // income moves it. The float is an asset, so it cannot be.
    takeFloat(db, '2026-10-04', 30000)
    const id = L.postEntry(db, { entry_date: '2026-10-06', memo: 'Brat stand deposit', lines: [
      { account_id: BANK, debit_cents: 830000 },
      { account_id: BRAT, credit_cents: 800000 },
      { account_id: FLOAT, credit_cents: 30000 }] })
    db.prepare(
      `UPDATE journal_line SET member_scope = 'nonmember'
        WHERE entry_id = ? AND account_id = ?`).run(id, BRAT)

    const nmi = nonMemberIncome(db, '2026-01-01', '2026-12-31')
    assert.equal(nmi.totalCents, 800000, 'the takings, not the gross deposit')
    assert.equal(nmi.nonMemberCents, 800000)

    // Booked the old way the same event reads 8,300 of income, which is a
    // different percentage against whatever else the club took that year.
    const other = buildStatement(db, '2026-01-01', '2026-12-31')
    assert.equal(other.activities.income.total.period, 800000)
  })
})

test('two separate deposits land exactly where one split deposit does', () => {
  // She enters the float back and the takings as two entries on the register
  // rather than one deposit split in two. The bank sees the same money, the
  // income is the same, and the float clears either way -- so there is no
  // reason to make her change how she works.
  const split = withDb((db) => {
    takeFloat(db, '2026-10-04', 30000)
    depositTakings(db, '2026-10-06', 800000, 30000)
    const s = buildStatement(db, '2026-01-01', '2026-12-31')
    const reg = L.register(db, BANK)
    return {
      income: s.activities.income.total.period,
      expenses: s.activities.expenses.total.period,
      bank: reg.at(-1)?.running_cents ?? 0,
      float: s.balanceSheet.assets.lines.find((l) => l.startupFunds)?.closing ?? 0,
      balances: s.balanceSheet.balances
    }
  })

  const twoEntries = withDb((db) => {
    takeFloat(db, '2026-10-04', 30000)
    // The float coming home, on its own line of the register.
    L.postEntry(db, { entry_date: '2026-10-06', memo: 'Startup funds back', lines: [
      { account_id: BANK, debit_cents: 30000 }, { account_id: FLOAT, credit_cents: 30000 }] })
    // And the takings, on theirs.
    L.postEntry(db, { entry_date: '2026-10-06', memo: 'Brat stand takings', lines: [
      { account_id: BANK, debit_cents: 800000 }, { account_id: BRAT, credit_cents: 800000 }] })
    const s = buildStatement(db, '2026-01-01', '2026-12-31')
    const reg = L.register(db, BANK)
    return {
      income: s.activities.income.total.period,
      expenses: s.activities.expenses.total.period,
      bank: reg.at(-1)?.running_cents ?? 0,
      float: s.balanceSheet.assets.lines.find((l) => l.startupFunds)?.closing ?? 0,
      balances: s.balanceSheet.balances
    }
  })

  assert.deepEqual(twoEntries, split)
  assert.equal(twoEntries.income, 800000, 'the takings, not the gross')
  assert.equal(twoEntries.float, 0, 'the float came home')
  // 300 out, then 300 and 8,000 back: the club is 8,000 better off.
  assert.equal(twoEntries.bank, 800000)
})
