import type { DB } from './db/connection.ts'
import * as L from './ledger.ts'
import { categoryKey } from '../shared/types.ts'

/**
 * Brings a club's existing bookkeeping spreadsheet into the ledger.
 *
 * The shape these treasurers keep is a "spread" register: one row per
 * transaction, a column per category, and the amount typed into whichever
 * column it belongs to, with a check figure on the end proving the row adds
 * up. That is a journal entry written sideways, which is why it converts
 * cleanly: the bank is one side, the filled columns are the other.
 *
 * Only the Income and Expenses registers are read. The monthly statement tabs
 * in the same workbook are derived from them, and Club Manager computes those
 * itself -- importing them as well would double every figure.
 */

export interface RawSheet {
  name: string
  /** Row-major cells, 0-based. Dates arrive as Date, numbers as number. */
  rows: Array<Array<unknown>>
}

export type SheetKind = 'income' | 'expense'

export interface CategoryColumn {
  col: number
  header: string
}

export interface SheetLayout {
  name: string
  kind: SheetKind
  headerRow: number
  /** Every column that could hold the row's date, leftmost first. */
  dateCols: number[]
  amountCol: number
  payeeCol: number | null
  paidByCol: number | null
  noteCol: number
  clearedCol: number | null
  categories: CategoryColumn[]
}

export interface ParsedRow {
  sheet: string
  /** 1-based, so an issue can be pointed at in Excel. */
  excelRow: number
  kind: SheetKind
  date: string
  payee: string | null
  reference: string | null
  note: string | null
  statedCents: number
  splitCents: number
  /** True when the row had no date of its own and took the one above it. */
  dateInherited: boolean
  cleared: boolean
  splits: Array<{ header: string; cents: number }>
}

/**
 * What a register's own totals row says, against what was actually read off it.
 *
 * This exists because the per-row check figure cannot catch the one failure
 * that matters most: a row skipped entirely. A dropped row takes its check
 * figure with it, so every row that *was* read still balances and the import
 * looks clean while the books are quietly short. Comparing against the tab's
 * own "12 Month Total" is the only check that notices.
 */
export interface SheetTotal {
  sheet: string
  /** What the tab's own totals row says, or null if it has none. */
  statedCents: number | null
  /** What the rows that were read add up to. */
  readCents: number
}

export interface WorkbookReading {
  layouts: SheetLayout[]
  rows: ParsedRow[]
  skipped: string[]
  totals: SheetTotal[]
}

const norm = (v: unknown): string => String(v ?? '').trim()

/**
 * A monthly or yearly total, which carries an amount and category figures just
 * like a transaction does.
 *
 * Normally they are told apart by having no date, but a row that inherits the
 * date above it has no date either, so this has to be explicit. Importing one
 * would double a month. If a club words its totals differently and one slips
 * through, the register's own total will come up short against what was read,
 * which is checked and shown before anything is written.
 */
const isTotalsRow = (cells: unknown[], upTo: number): boolean =>
  cells.slice(0, Math.max(upTo, 1)).some((c) => /\btotals?\b/i.test(norm(c)))
const lower = (v: unknown): string => norm(v).toLowerCase()

function toCents(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null
  const cleaned = String(v).replace(/[$,\s]/g, '')
  if (!/^-?\(?\d*\.?\d+\)?$/.test(cleaned)) return null
  const negative = cleaned.startsWith('(') && cleaned.endsWith(')')
  const n = Number.parseFloat(cleaned.replace(/[()]/g, ''))
  if (!Number.isFinite(n)) return null
  return Math.round((negative ? -n : n) * 100)
}

function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    // Spreadsheet dates carry no timezone; take the date as written.
    const y = v.getUTCFullYear()
    const m = String(v.getUTCMonth() + 1).padStart(2, '0')
    const d = String(v.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = norm(v)
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s)
  if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`
  return null
}

/** Income or expenses, from the tab name, falling back to the amount heading. */
function kindOf(sheetName: string, amountHeader: string): SheetKind | null {
  const n = sheetName.toLowerCase()
  if (n.includes('expense')) return 'expense'
  if (n.includes('income')) return 'income'
  const a = amountHeader.toLowerCase()
  if (a.includes('deposit')) return 'income'
  if (a.includes('paid')) return 'expense'
  return null
}

/**
 * Works out where everything is. The header row is found by looking for
 * "date" in the first column, because these workbooks put a grouping row
 * above the real headings on some tabs and not others.
 */
export function detectLayout(sheet: RawSheet): SheetLayout | null {
  let headerRow = -1
  for (let r = 0; r < Math.min(12, sheet.rows.length); r++) {
    if (lower(sheet.rows[r]?.[0]).includes('date')) { headerRow = r; break }
  }
  if (headerRow === -1) return null

  const headers = sheet.rows[headerRow] ?? []
  const find = (test: (h: string) => boolean): number =>
    headers.findIndex((h) => test(lower(h)))

  const amountCol = find((h) => h.includes('amt') || h.includes('amount'))
  const noteCol = find((h) => h.startsWith('note'))
  const checkCol = find((h) => h.includes('check figure'))
  if (amountCol === -1 || noteCol === -1) return null

  const kind = kindOf(sheet.name, norm(headers[amountCol]))
  if (!kind) return null

  const payeeCol = find((h) => h === 'payee')
  const paidByCol = find((h) => h === 'paid by')

  // the tick column has no heading and sits between the amount and the note
  let clearedCol: number | null = null
  for (let c = amountCol + 1; c < noteCol; c++) {
    if (norm(headers[c]) === '') { clearedCol = c; break }
  }

  const limit = checkCol === -1 ? headers.length : checkCol
  const categories: CategoryColumn[] = []
  for (let c = noteCol + 1; c < limit; c++) {
    const header = norm(headers[c])
    if (header !== '') categories.push({ col: c, header })
  }
  if (categories.length === 0) return null

  // The date is not always in the first column. One of these tabs stacks two
  // layouts: an upper block headed "Range Night Date" in column 1, and a lower
  // block that starts at the "Deposited" column, where the deposit date is the
  // only date on the row. Trusting a fixed position silently dropped an entire
  // block of real income. Everything left of the amount is a candidate instead,
  // which is safe because a total row or a spacer carries no date at all.
  const dateCols = Array.from({ length: Math.max(amountCol, 1) }, (_, i) => i)

  return {
    name: sheet.name,
    kind,
    headerRow,
    dateCols,
    amountCol,
    payeeCol: payeeCol === -1 ? null : payeeCol,
    paidByCol: paidByCol === -1 ? null : paidByCol,
    noteCol,
    clearedCol,
    categories
  }
}

/**
 * Reads the register rows. A row counts only if one of the columns left of the
 * amount holds a date -- which is what separates real transactions from the
 * monthly totals, the blank spacers and the stray formula cells these sheets
 * are full of. Only a real date counts: a number is never read as one, so an
 * attendance count or a cheque number cannot be mistaken for a transaction.
 */
export function readWorkbook(sheets: RawSheet[]): WorkbookReading {
  const layouts: SheetLayout[] = []
  const rows: ParsedRow[] = []
  const skipped: string[] = []
  const totals: SheetTotal[] = []

  for (const sheet of sheets) {
    const layout = detectLayout(sheet)
    if (!layout) {
      skipped.push(sheet.name)
      continue
    }
    layouts.push(layout)
    const firstRowOfSheet = rows.length

    // The tab's own grand total, wherever its label sits.
    let statedTotal: number | null = null
    for (const cells of sheet.rows) {
      const labelled = (cells ?? []).slice(0, layout.amountCol)
        .some((c) => /\b(12|twelve)\s*month\s*total\b/i.test(norm(c)))
      if (!labelled) continue
      statedTotal = toCents((cells ?? [])[layout.amountCol])
      break
    }

    // The date column can be left blank on a row that belongs with the one
    // above it -- a second cheque to the same payee on the same day, written
    // as a continuation. A person reads the date off the line above; so does
    // this. On her 2024 register that one row was $1.43 of bank charges.
    let lastDate: string | null = null

    for (let r = layout.headerRow + 1; r < sheet.rows.length; r++) {
      const cells = sheet.rows[r] ?? []
      let date: string | null = null
      for (const c of layout.dateCols) {
        date = toIsoDate(cells[c])
        if (date) break
      }
      if (date) lastDate = date

      // Totals rows carry an amount and category figures too, and the only
      // thing that used to tell them apart was having no date.
      const totals = isTotalsRow(cells, Math.max(layout.noteCol + 1, layout.amountCol))
      if (totals) continue

      const dateInherited = date === null && lastDate !== null
      if (!date) {
        if (!lastDate) continue
        date = lastDate
      }

      const splits: Array<{ header: string; cents: number }> = []
      for (const cat of layout.categories) {
        const cents = toCents(cells[cat.col])
        if (cents !== null && cents !== 0) splits.push({ header: cat.header, cents })
      }

      const stated = toCents(cells[layout.amountCol]) ?? 0
      if (stated === 0 && splits.length === 0) continue

      rows.push({
        sheet: sheet.name,
        excelRow: r + 1,
        kind: layout.kind,
        date,
        payee: layout.payeeCol !== null ? (norm(cells[layout.payeeCol]) || null) : null,
        reference: layout.paidByCol !== null ? (norm(cells[layout.paidByCol]) || null) : null,
        note: norm(cells[layout.noteCol]) || null,
        statedCents: stated,
        splitCents: splits.reduce((a, s) => a + s.cents, 0),
        dateInherited,
        cleared: layout.clearedCol !== null && norm(cells[layout.clearedCol]) !== '',
        splits
      })
    }

    totals.push({
      sheet: sheet.name,
      statedCents: statedTotal,
      readCents: rows.slice(firstRowOfSheet).reduce((a, x) => a + x.statedCents, 0)
    })
  }

  return { layouts, rows, skipped, totals }
}

// ------------------------------------------------------------------ planning
/**
 * Which account each category column posts to, keyed by register *and* column.
 *
 * Keyed by the column name alone, a word that appears in both registers --
 * "Ammunition" is both something the club sells and something it buys, and so
 * is "Reimbursable" -- would collide, and one register's rows would quietly
 * post to the other's account. That left income negative and expenses short by
 * the same amount, with the net correct, so nothing looked wrong.
 */
export type CategoryMapping = Record<string, number>

export { categoryKey } from '../shared/types.ts'

export interface PlannedEntry {
  sheet: string
  excelRow: number
  date: string
  description: string
  reference: string | null
  amountCents: number
  kind: SheetKind
  action: 'post' | 'skip' | 'already' | 'changed'
  issues: string[]
  lines: Array<{ account_id: number; debit_cents?: number; credit_cents?: number }>
  sourceId: number
  /** What the spreadsheet row said, so a later import can spot an edit. */
  fingerprint: string
  cleared: boolean
}

export interface FinancialPlan {
  bankAccountId: number
  entries: PlannedEntry[]
  unmappedHeaders: string[]
  summary: {
    total: number
    willPost: number
    willUpdate: number
    alreadyImported: number
    skipped: number
    incomeCents: number
    expenseCents: number
    years: number[]
  }
}

/**
 * What the row actually said, so a re-import can tell an edited row from an
 * untouched one. The source id only identifies *which* row it is; without
 * this, correcting a figure in the spreadsheet and importing again left the
 * old entry sitting there unchanged and unmentioned.
 */
export function fingerprintOf(row: ParsedRow): string {
  const splits = row.splits
    .map((s) => `${s.header}=${s.cents}`)
    .sort()
    .join(';')
  return [row.date, row.kind, row.statedCents, row.payee ?? '', row.reference ?? '',
    row.note ?? '', row.cleared ? 'c' : '', splits].join('|')
}

/**
 * A stable id per spreadsheet row, so importing the same workbook twice
 * recognises what is already in and brings in only what is new. The unique
 * index on (source, source_id) is the backstop if this ever let one through.
 */
export function sourceIdFor(sheet: string, excelRow: number): number {
  const key = `${sheet}#${excelRow}`
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 1   // positive, fits comfortably in SQLite's INTEGER
}

/** Rough match of a spreadsheet column heading to an account name. */
export function guessMapping(
  headers: Array<{ header: string; kind: SheetKind }>, accounts: L.Account[]
): CategoryMapping {
  const tokens = (s: string): string[] =>
    s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((t) => t.length > 2)

  const out: CategoryMapping = {}
  for (const { header, kind } of headers) {
    const wanted = kind === 'income' ? 'revenue' : 'expense'
    const pool = accounts.filter((a) => a.type === wanted && a.active === 1)
    const ht = tokens(header)
    let best: { id: number; score: number } | null = null

    for (const a of pool) {
      const at = tokens(a.name)
      const overlap = ht.filter((t) => at.some((x) => x.startsWith(t) || t.startsWith(x))).length
      if (overlap === 0) continue
      const score = overlap / Math.max(ht.length, at.length)
      if (!best || score > best.score) best = { id: a.id, score }
    }
    if (best && best.score >= 0.34) out[categoryKey(kind, header)] = best.id
  }
  return out
}

export function planFinancialImport(
  db: DB, rows: ParsedRow[], mapping: CategoryMapping, bankAccountId: number
): FinancialPlan {
  const existing = new Map(
    (db.prepare(
      `SELECT id, source_id, source_fingerprint, entry_date FROM journal_entry
        WHERE source = 'import' AND source_id IS NOT NULL AND deleted_at IS NULL`
    ).all() as Array<{
      id: number; source_id: number; source_fingerprint: string | null; entry_date: string
    }>).map((r) => [r.source_id, r])
  )

  // What each of those entries actually posts.
  //
  // The fingerprint describes the spreadsheet row and nothing else, so it
  // cannot see a mapping that was wrong: re-importing with the column pointed
  // at the right account would report "already imported" and leave the bad
  // posting exactly where it was. Comparing the entry itself catches that, and
  // catches an entry from a version that stored no fingerprint at all.
  const postedLines = new Map<number, string>()
  {
    const rows = db.prepare(
      `SELECT entry_id, account_id, debit_cents, credit_cents FROM journal_line
        WHERE entry_id IN (SELECT id FROM journal_entry
                            WHERE source = 'import' AND deleted_at IS NULL)`
    ).all() as Array<{
      entry_id: number; account_id: number; debit_cents: number; credit_cents: number
    }>
    const grouped = new Map<number, string[]>()
    for (const r of rows) {
      const list = grouped.get(r.entry_id) ?? []
      list.push(`${r.account_id}:${r.debit_cents}:${r.credit_cents}`)
      grouped.set(r.entry_id, list)
    }
    for (const [entryId, list] of grouped) postedLines.set(entryId, list.sort().join('|'))
  }

  /** The same shape, built from what this import would post. */
  const shapeOf = (lines: PlannedEntry['lines']): string =>
    lines.map((l) => `${l.account_id}:${l.debit_cents ?? 0}:${l.credit_cents ?? 0}`)
      .sort().join('|')

  const unmapped = new Set<string>()
  const years = new Set<number>()
  let incomeCents = 0
  let expenseCents = 0

  const entries: PlannedEntry[] = rows.map((row) => {
    const issues: string[] = []
    let blocking = false
    const sourceId = sourceIdFor(row.sheet, row.excelRow)

    if (row.dateInherited) {
      // Not a problem, but not something to do silently either: the date was
      // taken from the row above because the row itself had none.
      issues.push(`This row has no date in the spreadsheet. It has been dated ${row.date}, `
        + 'taken from the row above it.')
    }
    if (row.splits.length === 0) {
      issues.push('No category has an amount on this row.')
      blocking = true
    }
    for (const s of row.splits) {
      if (mapping[categoryKey(row.kind, s.header)] === undefined) {
        unmapped.add(s.header)
        issues.push(`"${s.header}" is not matched to an account yet.`)
        blocking = true
      }
    }
    if (row.statedCents !== 0 && row.splitCents !== row.statedCents) {
      const diff = Math.abs(row.statedCents - row.splitCents) / 100
      issues.push(
        `The categories add up to $${(row.splitCents / 100).toFixed(2)} but the row says ` +
        `$${(row.statedCents / 100).toFixed(2)} -- a difference of $${diff.toFixed(2)}.`
      )
      blocking = true
    }

    const total = row.splitCents
    const lines: PlannedEntry['lines'] = []
    if (!blocking) {
      // income: the bank goes up and the categories are credits
      // expense: the categories are debits and the bank goes down
      if (row.kind === 'income') {
        lines.push({ account_id: bankAccountId, debit_cents: total })
        for (const s of row.splits) {
          const id = mapping[categoryKey('income', s.header)]!
          lines.push(s.cents >= 0
            ? { account_id: id, credit_cents: s.cents }
            : { account_id: id, debit_cents: -s.cents })
        }
      } else {
        for (const s of row.splits) {
          const id = mapping[categoryKey('expense', s.header)]!
          lines.push(s.cents >= 0
            ? { account_id: id, debit_cents: s.cents }
            : { account_id: id, credit_cents: -s.cents })
        }
        lines.push({ account_id: bankAccountId, credit_cents: total })
      }
    }

    const fingerprint = fingerprintOf(row)
    const was = existing.get(sourceId)
    const seenBefore = was !== undefined

    // Two different questions, and both have to be asked.
    //
    // The fingerprint answers "did the spreadsheet row change?" -- it carries
    // the note, the payee and the tick, which never reach the ledger lines.
    // Comparing the posted entry answers "is it in the books the way it would
    // go in now?", which is the one that catches a column mapped to the wrong
    // account. Neither question subsumes the other.
    const rowChanged = seenBefore
      && was.source_fingerprint !== null && was.source_fingerprint !== fingerprint
    const postingChanged = seenBefore && !blocking
      && (was.entry_date !== row.date || postedLines.get(was.id) !== shapeOf(lines))
    const edited = rowChanged || postingChanged

    if (edited) {
      issues.push(rowChanged
        ? 'This row has changed in the spreadsheet since it was imported. '
          + 'Importing again will replace the entry with what the row says now.'
        : 'This row is in the books against a different account than the one '
          + 'chosen now. Importing again will move it.')
    } else if (seenBefore) {
      issues.push('This row has been imported before and will be left alone.')
    }

    const action: PlannedEntry['action'] =
      blocking ? 'skip' : edited ? 'changed' : seenBefore ? 'already' : 'post'
    if (action === 'post' || action === 'changed') {
      years.add(Number(row.date.slice(0, 4)))
      if (row.kind === 'income') incomeCents += total; else expenseCents += total
    }

    return {
      sheet: row.sheet,
      excelRow: row.excelRow,
      date: row.date,
      description: row.payee ?? row.note ?? 'Imported transaction',
      reference: row.reference,
      amountCents: total,
      kind: row.kind,
      action,
      issues,
      lines,
      sourceId,
      fingerprint,
      cleared: row.cleared
    }
  })

  return {
    bankAccountId,
    entries,
    unmappedHeaders: [...unmapped].sort(),
    summary: {
      total: entries.length,
      willPost: entries.filter((e) => e.action === 'post').length,
      willUpdate: entries.filter((e) => e.action === 'changed').length,
      alreadyImported: entries.filter((e) => e.action === 'already').length,
      skipped: entries.filter((e) => e.action === 'skip').length,
      incomeCents,
      expenseCents,
      years: [...years].sort()
    }
  }
}

export interface FinancialImportResult {
  posted: number
  /** Entries replaced because the spreadsheet row had changed. */
  updated: number
  skipped: number
  alreadyImported: number
}

/** All of it lands or none of it does. */
export function applyFinancialImport(db: DB, plan: FinancialPlan): FinancialImportResult {
  let posted = 0
  let updated = 0

  const live = db.prepare(
    `SELECT id, source_id FROM journal_entry
      WHERE source = 'import' AND source_id IS NOT NULL AND deleted_at IS NULL`
  ).all() as Array<{ id: number; source_id: number }>
  const entryBySource = new Map(live.map((r) => [r.source_id, r.id]))

  const run = db.transaction(() => {
    for (const e of plan.entries) {
      if (e.action !== 'post' && e.action !== 'changed') continue

      if (e.action === 'changed') {
        // Void rather than edit in place: the old figures stay in the ledger's
        // own history and in the audit trail, which is what a book of record
        // owes anyone asking later why a number moved.
        const old = entryBySource.get(e.sourceId)
        if (old !== undefined) L.voidEntry(db, old)
      }

      const id = L.postEntry(db, {
        entry_date: e.date,
        memo: e.description,
        reference: e.reference,
        payee: e.kind === 'expense' ? e.description : null,
        source: 'import',
        source_id: e.sourceId,
        lines: e.lines
      })
      db.prepare('UPDATE journal_entry SET source_fingerprint = ? WHERE id = ?')
        .run(e.fingerprint, id)

      if (e.cleared) {
        db.prepare(
          `UPDATE journal_line SET cleared_on = ?
            WHERE entry_id = ? AND account_id = ?`
        ).run(e.date, id, plan.bankAccountId)
      }
      if (e.action === 'changed') updated++; else posted++
    }
  })

  run()
  return {
    posted,
    updated,
    skipped: plan.summary.skipped,
    alreadyImported: plan.summary.alreadyImported
  }
}
