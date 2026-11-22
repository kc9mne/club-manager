import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export type DB = Database.Database

/**
 * Opens the club database with durability settings chosen for a clubhouse
 * laptop that will, eventually, lose power mid-transaction.
 *
 *  - WAL keeps readers from blocking the writer (needed for the Phase 2
 *    LAN check-in page reading while the treasurer writes).
 *  - synchronous=FULL costs write speed but survives a hard power cut. At
 *    ~100 members the speed is irrelevant and the durability is not.
 */
export function openDatabase(file: string): DB {
  mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  return db
}

/** Stamp subsequent writes with the operator's name, for the audit trail. */
export function setAuditActor(db: DB, actor: string): void {
  db.prepare('UPDATE _audit_actor SET actor = ? WHERE id = 1').run(actor || 'system')
}

/** Returns null if the file is healthy, otherwise the first problem found. */
export function integrityProblem(db: DB): string | null {
  const rows = db.pragma('integrity_check') as Array<{ integrity_check: string }>
  const first = rows[0]?.integrity_check
  return !first || first === 'ok' ? null : first
}
