// Which migrations are still to run. Once updates arrive on their own this
// decides whether a copy of the books is put aside first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase } from '../src/main/db/connection.ts'
import { applyMigrations, pendingMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'

function withDb<T>(fn: (db: ReturnType<typeof openDatabase>, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-mig-'))
  const db = openDatabase(join(dir, 't.db'))
  try { return fn(db, dir) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

test('a brand new database has every migration still to run', () => {
  withDb((db) => {
    const pending = pendingMigrations(db, MIGRATIONS)
    assert.equal(pending.length, MIGRATIONS.length)
    assert.equal(pending[0], 1, 'and they come back in order')
  })
})

test('a database that is up to date has none', () => {
  withDb((db) => {
    applyMigrations(db, MIGRATIONS)
    assert.deepEqual(pendingMigrations(db, MIGRATIONS), [])
  })
})

test('only the ones it has not had are reported', () => {
  withDb((db) => {
    const firstFew = MIGRATIONS.slice(0, 3)
    applyMigrations(db, firstFew)
    const pending = pendingMigrations(db, MIGRATIONS)
    assert.deepEqual(pending, MIGRATIONS.slice(3).map((m) => m.version))
  })
})

test('asking does not create the bookkeeping table as a side effect', () => {
  withDb((db) => {
    pendingMigrations(db, MIGRATIONS)
    const t = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migration'`
    ).get()
    assert.equal(t, undefined, 'a question must not change the thing it asks about')
  })
})

test('the copy put aside is a readable database of its own', () => {
  withDb((db, dir) => {
    applyMigrations(db, MIGRATIONS)
    const copy = join(dir, 'aside.db')
    // The same call the app makes before it migrates.
    db.prepare('VACUUM INTO ?').run(copy)
    assert.ok(existsSync(copy))

    const reopened = openDatabase(copy)
    try {
      const n = (reopened.prepare('SELECT COUNT(*) c FROM account').get() as { c: number }).c
      assert.ok(n > 0, 'the chart of accounts came across')
      assert.deepEqual(pendingMigrations(reopened, MIGRATIONS), [],
        'and it is at the same schema version')
    } finally { reopened.close() }
  })
})
