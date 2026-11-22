import type { DB } from './connection'

/**
 * Tables whose every change is recorded. Triggers are generated from the live
 * column list rather than hand-written, so adding a column to a migration can
 * never silently leave it out of the audit trail.
 */
export const AUDITED_TABLES = [
  'entity',
  'household',
  'member',
  'membership_type',
  'membership',
  'work_hour_entry',
  'app_setting',
  'account',
  'journal_entry',
  'journal_line',
  'bank_reconciliation',
  'app_user'
] as const

/**
 * Columns kept out of the audit trail entirely. A PIN hash and its salt have
 * no business being copied into a table that is, by design, append-only and
 * readable from the Activity screen.
 */
const NEVER_AUDIT: Record<string, string[]> = {
  app_user: ['pin_hash', 'pin_salt']
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`
const ACTOR = `COALESCE((SELECT actor FROM _audit_actor WHERE id = 1),'system')`

function columnsOf(db: DB, table: string): string[] {
  const rows = db.pragma(`table_info(${JSON.stringify(table)})`) as Array<{ name: string }>
  return rows.map((r) => r.name)
}

/** json_object('a', NEW."a", 'b', NEW."b", ...) */
function jsonOf(alias: 'NEW' | 'OLD', cols: string[]): string {
  const parts = cols.map((c) => `'${c}', ${alias}."${c}"`).join(', ')
  return `json_object(${parts})`
}

function insertRow(
  table: string,
  action: 'insert' | 'update' | 'delete',
  rowId: string,
  before: string,
  after: string
): string {
  return `INSERT INTO audit_log (at, actor, table_name, row_id, action, before_json, after_json)
          VALUES (${NOW}, ${ACTOR}, '${table}', ${rowId}, '${action}', ${before}, ${after});`
}

/**
 * Drops and recreates all audit triggers. Safe to run on every startup --
 * it reconciles the triggers with whatever the schema currently looks like.
 */
export function installAuditTriggers(db: DB): number {
  // Matched in JS rather than with SQL LIKE ... ESCAPE: a literal backslash has
  // to survive both the template literal and the SQL tokenizer, and silently
  // collapses to an empty ESCAPE expression if either layer eats it.
  const existing = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
    .all() as Array<{ name: string }>)
    .filter((t) => /__aud_(ins|upd|del)$/.test(t.name))

  const build = db.transaction(() => {
    for (const t of existing) db.exec(`DROP TRIGGER IF EXISTS "${t.name}"`)

    let count = 0
    for (const table of AUDITED_TABLES) {
      const excluded = NEVER_AUDIT[table] ?? []
      const cols = columnsOf(db, table).filter((c) => !excluded.includes(c))
      if (cols.length === 0) continue
      // row_id is only meaningful for tables keyed by an integer id
      const hasId = cols.includes('id')
      const newId = hasId ? 'NEW."id"' : 'NULL'
      const oldId = hasId ? 'OLD."id"' : 'NULL'
      const jNew = jsonOf('NEW', cols)
      const jOld = jsonOf('OLD', cols)

      db.exec(`CREATE TRIGGER "${table}__aud_ins" AFTER INSERT ON "${table}" BEGIN
                 ${insertRow(table, 'insert', newId, 'NULL', jNew)}
               END;`)
      db.exec(`CREATE TRIGGER "${table}__aud_upd" AFTER UPDATE ON "${table}" BEGIN
                 ${insertRow(table, 'update', newId, jOld, jNew)}
               END;`)
      db.exec(`CREATE TRIGGER "${table}__aud_del" AFTER DELETE ON "${table}" BEGIN
                 ${insertRow(table, 'delete', oldId, jOld, 'NULL')}
               END;`)
      count += 3
    }
    return count
  })

  return build()
}
