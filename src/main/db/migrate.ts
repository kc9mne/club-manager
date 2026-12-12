import type { DB } from './connection'

export interface Migration {
  version: number
  name: string
  sql: string
}

/**
 * Applies pending migrations in version order. Each runs inside its own
 * transaction, so a failure leaves the database at the last good version
 * rather than half-built.
 *
 * Migrations are passed in rather than read here, so this is testable outside
 * the Electron/Vite bundle.
 */
export function applyMigrations(db: DB, migrations: Migration[]): { applied: number[]; version: number } {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migration (
             version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`)

  const done = new Set(
    (db.prepare('SELECT version FROM schema_migration').all() as Array<{ version: number }>)
      .map((r) => r.version)
  )

  const applied: number[] = []
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (done.has(m.version)) continue
    const run = db.transaction(() => {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)')
        .run(m.version, new Date().toISOString())
    })
    run()
    applied.push(m.version)
  }

  const version = (db.prepare('SELECT COALESCE(MAX(version),0) v FROM schema_migration')
    .get() as { v: number }).v
  return { applied, version }
}

/**
 * Which migrations a database has not had yet.
 *
 * Used to decide whether to put a copy aside before touching the schema: once
 * updates arrive on their own, a migration can run on a club's live books
 * without anybody having chosen that moment, and a copy from thirty seconds
 * earlier is the difference between a bad release and a lost year.
 */
export function pendingMigrations(db: DB, migrations: Migration[]): number[] {
  const exists = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'`
  ).get()
  if (!exists) return migrations.map((m) => m.version).sort((a, b) => a - b)

  const done = new Set(
    (db.prepare('SELECT version FROM schema_migration').all() as Array<{ version: number }>)
      .map((r) => r.version)
  )
  return migrations.filter((m) => !done.has(m.version))
    .map((m) => m.version).sort((a, b) => a - b)
}
