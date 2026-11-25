// The printed statement is checked against the club's own paperwork line by
// line, so what appears on it -- and what does not -- is worth pinning down.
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
import { buildStatement } from '../src/main/reports.ts'

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-print-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'print test')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

const BANK = 101

test('a bank account shows on the balance sheet even holding nothing', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2025-01-01', [{ account_id: BANK, cents: 100000 }])
    const s = buildStatement(db, '2025-01-01', '2025-12-31')
    const names = s.balanceSheet.assets.lines.map((l) => l.name)
    // Her own statement lists the petty cash tin whether or not there is
    // anything in it, and a line that vanishes is a line she has to go
    // looking for.
    assert.ok(names.includes('Petty Cash'), names.join(', '))
  })
})

test('an unused expense account still stays off unless asked for', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2025-01-01', [{ account_id: BANK, cents: 100000 }])
    const s = buildStatement(db, '2025-01-01', '2025-12-31')
    assert.equal(s.activities.expenses.lines.some((l) => l.code === '5100'), false)
  })
})

test('the printed statement can ask for every account in the chart', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2025-01-01', [{ account_id: BANK, cents: 100000 }])
    const s = buildStatement(db, '2025-01-01', '2025-12-31', 1, true)
    assert.ok(s.activities.expenses.lines.some((l) => l.code === '5100'),
      'an account with nothing in it is listed so the two copies line up')
    assert.ok(s.activities.income.lines.length > 0)
  })
})

test('listing every account changes no figure', () => {
  withDb((db) => {
    L.setOpeningBalances(db, '2025-01-01', [{ account_id: BANK, cents: 443030 }])
    const lean = buildStatement(db, '2025-01-01', '2025-12-31')
    const full = buildStatement(db, '2025-01-01', '2025-12-31', 1, true)
    assert.equal(full.balanceSheet.totalAssets, lean.balanceSheet.totalAssets)
    assert.equal(full.activities.income.total.ytd, lean.activities.income.total.ytd)
    assert.equal(full.activities.expenses.total.ytd, lean.activities.expenses.total.ytd)
    assert.equal(full.balanceSheet.balances, true)
  })
})

test('a kept account never outlives its heading', () => {
  withDb((db) => {
    // Petty Cash is kept at zero; the group above it has to come too or the
    // printed sheet indents an account under nothing.
    L.setOpeningBalances(db, '2025-01-01', [{ account_id: BANK, cents: 100000 }])
    const s = buildStatement(db, '2025-01-01', '2025-12-31')
    const ids = new Set(s.balanceSheet.assets.lines.map((l) => l.id))
    for (const l of s.balanceSheet.assets.lines) {
      if (l.parent_id !== null) assert.ok(ids.has(l.parent_id), `${l.name} has no heading`)
    }
  })
})
