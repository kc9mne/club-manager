import type { DB } from './db/connection.ts'

export type AccountType = 'asset' | 'liability' | 'net_assets' | 'revenue' | 'expense'
export type MemberScope = 'member' | 'nonmember' | 'n/a'
export type EntrySource = 'manual' | 'dues' | 'import' | 'opening'

export interface Account {
  id: number
  entity_id: number
  parent_id: number | null
  code: string
  name: string
  type: AccountType
  is_bank: 0 | 1
  /** Shown apart from ordinary running on the printed statement. */
  fundraising: 0 | 1
  /** A change float taken out for an event, not income or expense. */
  startup_funds: 0 | 1
  description: string | null
  sort_order: number
  active: 0 | 1
}

export interface JournalLineInput {
  account_id: number
  debit_cents?: number
  credit_cents?: number
  memo?: string | null
  member_id?: number | null
  member_scope?: MemberScope
}

export interface JournalEntryInput {
  entity_id?: number
  entry_date: string
  memo?: string | null
  reference?: string | null
  payee?: string | null
  source?: EntrySource
  source_id?: number | null
  lines: JournalLineInput[]
}

export interface JournalLine extends JournalLineInput {
  id: number
  entry_id: number
  debit_cents: number
  credit_cents: number
  cleared_on: string | null
  reconciliation_id: number | null
  account_code?: string
  account_name?: string
}

export interface JournalEntry {
  id: number
  entity_id: number
  entry_date: string
  memo: string | null
  reference: string | null
  payee: string | null
  source: EntrySource
  source_id: number | null
  lines: JournalLine[]
}

const NOW = () => new Date().toISOString()

/**
 * Debit-normal accounts increase on the debit side; credit-normal on the
 * credit side. Everything that reports a "balance" runs through this, so a
 * revenue account reads as a positive number rather than a negative one.
 */
export function isDebitNormal(type: AccountType): boolean {
  return type === 'asset' || type === 'expense'
}

export function signedBalance(type: AccountType, debit: number, credit: number): number {
  return isDebitNormal(type) ? debit - credit : credit - debit
}

export class LedgerError extends Error {}

// ----------------------------------------------------------------- accounts
export function listAccounts(db: DB, opts: { includeInactive?: boolean } = {}): Account[] {
  return db.prepare(
    `SELECT id, entity_id, parent_id, code, name, type, is_bank, fundraising, startup_funds,
            description, sort_order, active
       FROM account
      WHERE deleted_at IS NULL ${opts.includeInactive ? '' : 'AND active = 1'}
      ORDER BY sort_order, code`
  ).all() as Account[]
}

export function getAccount(db: DB, id: number): Account | undefined {
  return db.prepare('SELECT * FROM account WHERE id = ? AND deleted_at IS NULL').get(id) as Account | undefined
}

export function createAccount(db: DB, b: Record<string, unknown>): number {
  const info = db.prepare(
    `INSERT INTO account (entity_id, parent_id, code, name, type, is_bank, fundraising, startup_funds, description, sort_order, active)
     VALUES (@entity_id, @parent_id, @code, @name, @type, @is_bank, @fundraising, @startup_funds, @description, @sort_order, @active)`
  ).run({
    entity_id: b.entity_id ?? 1,
    parent_id: b.parent_id ?? null,
    code: String(b.code ?? '').trim(),
    name: String(b.name ?? '').trim(),
    type: b.type,
    is_bank: b.is_bank ? 1 : 0,
    fundraising: b.fundraising ? 1 : 0,
    startup_funds: b.startup_funds ? 1 : 0,
    description: b.description ?? null,
    sort_order: b.sort_order ?? 999,
    active: b.active === undefined ? 1 : b.active ? 1 : 0
  })
  return Number(info.lastInsertRowid)
}

export function updateAccount(db: DB, id: number, b: Record<string, unknown>): void {
  const allowed = ['parent_id', 'code', 'name', 'type', 'is_bank', 'fundraising',
                   'startup_funds', 'description', 'sort_order', 'active']
  const keys = allowed.filter((k) => Object.prototype.hasOwnProperty.call(b, k))
  if (keys.length === 0) return

  if (b.parent_id !== undefined && b.parent_id !== null && Number(b.parent_id) === id) {
    throw new LedgerError('An account cannot be its own parent.')
  }
  db.prepare(
    `UPDATE account SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`
  ).run(...keys.map((k) => b[k] as never), NOW(), id)
}

/** Refuses while anything is posted to it -- deactivate instead, so history survives. */
export function deleteAccount(db: DB, id: number): void {
  const used = (db.prepare('SELECT COUNT(*) c FROM journal_line WHERE account_id = ?')
    .get(id) as { c: number }).c
  if (used > 0) {
    throw new LedgerError(
      `This account has ${used} posted transaction${used === 1 ? '' : 's'}. ` +
      'Retire it instead -- deleting it would break past statements.'
    )
  }
  const kids = (db.prepare('SELECT COUNT(*) c FROM account WHERE parent_id = ? AND deleted_at IS NULL')
    .get(id) as { c: number }).c
  if (kids > 0) throw new LedgerError('Move or remove the accounts underneath this one first.')

  db.prepare('UPDATE account SET deleted_at = ?, updated_at = ? WHERE id = ?').run(NOW(), NOW(), id)
}

// ------------------------------------------------------------------ posting
interface NormalizedLine {
  account_id: number
  debit_cents: number
  credit_cents: number
  memo: string | null
  member_id: number | null
  member_scope: MemberScope
}

function normalizeLines(lines: JournalLineInput[]): NormalizedLine[] {
  return lines.map((l) => ({
    account_id: Number(l.account_id),
    debit_cents: Math.round(Number(l.debit_cents ?? 0)),
    credit_cents: Math.round(Number(l.credit_cents ?? 0)),
    memo: l.memo ?? null,
    member_id: l.member_id ?? null,
    member_scope: l.member_scope ?? 'n/a'
  }))
}

/**
 * Validates an entry before anything is written.
 *
 * SQLite has no deferred constraints, so the balance rule cannot live in a
 * row-level trigger -- a two-line entry is legitimately unbalanced after the
 * first row goes in. Every write therefore funnels through here.
 */
export function validateEntry(input: JournalEntryInput): NormalizedLine[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.entry_date)) {
    throw new LedgerError('A transaction needs a date.')
  }
  const lines = normalizeLines(input.lines ?? [])
  if (lines.length < 2) throw new LedgerError('A transaction needs at least two lines.')

  for (const l of lines) {
    if (!Number.isFinite(l.account_id) || l.account_id <= 0) {
      throw new LedgerError('Every line needs an account.')
    }
    if (l.debit_cents < 0 || l.credit_cents < 0) {
      throw new LedgerError('Amounts cannot be negative. Put the amount on the other side instead.')
    }
    if ((l.debit_cents === 0) === (l.credit_cents === 0)) {
      throw new LedgerError('Each line must be either a debit or a credit, and not zero.')
    }
  }

  const debits = lines.reduce((a, l) => a + l.debit_cents, 0)
  const credits = lines.reduce((a, l) => a + l.credit_cents, 0)
  if (debits !== credits) {
    const diff = Math.abs(debits - credits) / 100
    throw new LedgerError(
      `This transaction is out of balance by $${diff.toFixed(2)}. ` +
      'Debits and credits have to come to the same total.'
    )
  }
  return lines
}

export function postEntry(db: DB, input: JournalEntryInput): number {
  const lines = validateEntry(input)

  const run = db.transaction(() => {
    const info = db.prepare(
      `INSERT INTO journal_entry (entity_id, entry_date, memo, reference, payee, source, source_id)
       VALUES (@entity_id, @entry_date, @memo, @reference, @payee, @source, @source_id)`
    ).run({
      entity_id: input.entity_id ?? 1,
      entry_date: input.entry_date,
      memo: input.memo ?? null,
      reference: input.reference ?? null,
      payee: input.payee ?? null,
      source: input.source ?? 'manual',
      source_id: input.source_id ?? null
    })
    const entryId = Number(info.lastInsertRowid)

    const ins = db.prepare(
      `INSERT INTO journal_line
         (entry_id, account_id, debit_cents, credit_cents, memo, member_id, member_scope, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    lines.forEach((l, i) =>
      ins.run(entryId, l.account_id, l.debit_cents, l.credit_cents, l.memo, l.member_id, l.member_scope, i))
    return entryId
  })

  return run()
}

/** Replaces an entry's lines wholesale -- simpler to reason about than diffing. */
export function updateEntry(db: DB, id: number, input: JournalEntryInput): void {
  const lines = validateEntry(input)
  const run = db.transaction(() => {
    db.prepare(
      `UPDATE journal_entry
          SET entry_date = @entry_date, memo = @memo, reference = @reference,
              payee = @payee, updated_at = @now
        WHERE id = @id AND deleted_at IS NULL`
    ).run({
      id,
      entry_date: input.entry_date,
      memo: input.memo ?? null,
      reference: input.reference ?? null,
      payee: input.payee ?? null,
      now: NOW()
    })
    db.prepare('DELETE FROM journal_line WHERE entry_id = ?').run(id)
    const ins = db.prepare(
      `INSERT INTO journal_line
         (entry_id, account_id, debit_cents, credit_cents, memo, member_id, member_scope, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    lines.forEach((l, i) =>
      ins.run(id, l.account_id, l.debit_cents, l.credit_cents, l.memo, l.member_id, l.member_scope, i))
  })
  run()
}

export function voidEntry(db: DB, id: number): void {
  db.prepare('UPDATE journal_entry SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(NOW(), NOW(), id)
}

export function getEntry(db: DB, id: number): JournalEntry | undefined {
  const head = db.prepare('SELECT * FROM journal_entry WHERE id = ? AND deleted_at IS NULL')
    .get(id) as JournalEntry | undefined
  if (!head) return undefined
  head.lines = db.prepare(
    `SELECT jl.*, a.code AS account_code, a.name AS account_name
       FROM journal_line jl JOIN account a ON a.id = jl.account_id
      WHERE jl.entry_id = ? ORDER BY jl.sort_order, jl.id`
  ).all(id) as JournalLine[]
  return head
}

export function listEntries(
  db: DB, opts: { from?: string; to?: string; accountId?: number; limit?: number } = {}
): JournalEntry[] {
  const where = ['je.deleted_at IS NULL']
  const params: Record<string, unknown> = { limit: opts.limit ?? 500 }
  if (opts.from) { where.push('je.entry_date >= @from'); params.from = opts.from }
  if (opts.to) { where.push('je.entry_date <= @to'); params.to = opts.to }
  if (opts.accountId) {
    where.push('EXISTS (SELECT 1 FROM journal_line l WHERE l.entry_id = je.id AND l.account_id = @accountId)')
    params.accountId = opts.accountId
  }

  const heads = db.prepare(
    `SELECT je.* FROM journal_entry je
      WHERE ${where.join(' AND ')}
      ORDER BY je.entry_date DESC, je.id DESC LIMIT @limit`
  ).all(params) as JournalEntry[]
  if (heads.length === 0) return []

  const ids = heads.map((h) => h.id)
  const lines = db.prepare(
    `SELECT jl.*, a.code AS account_code, a.name AS account_name
       FROM journal_line jl JOIN account a ON a.id = jl.account_id
      WHERE jl.entry_id IN (${ids.map(() => '?').join(',')})
      ORDER BY jl.sort_order, jl.id`
  ).all(...ids) as JournalLine[]

  const byEntry = new Map<number, JournalLine[]>()
  for (const l of lines) {
    const list = byEntry.get(l.entry_id) ?? []
    list.push(l)
    byEntry.set(l.entry_id, list)
  }
  for (const h of heads) h.lines = byEntry.get(h.id) ?? []
  return heads
}

// ----------------------------------------------------------------- balances
export interface AccountTotals { debit: number; credit: number }

/** Totals per account over a date window. Omit both bounds for all time. */
export function accountTotals(
  db: DB, opts: { from?: string; to?: string } = {}
): Map<number, AccountTotals> {
  const where = ['je.deleted_at IS NULL']
  const params: Record<string, unknown> = {}
  if (opts.from) { where.push('je.entry_date >= @from'); params.from = opts.from }
  if (opts.to) { where.push('je.entry_date <= @to'); params.to = opts.to }

  const rows = db.prepare(
    `SELECT jl.account_id AS id,
            COALESCE(SUM(jl.debit_cents), 0)  AS debit,
            COALESCE(SUM(jl.credit_cents), 0) AS credit
       FROM journal_line jl
       JOIN journal_entry je ON je.id = jl.entry_id
      WHERE ${where.join(' AND ')}
      GROUP BY jl.account_id`
  ).all(params) as Array<{ id: number; debit: number; credit: number }>

  return new Map(rows.map((r) => [r.id, { debit: r.debit, credit: r.credit }]))
}

export interface TrialBalanceRow {
  account: Account
  debit: number
  credit: number
  balance: number
}

export function trialBalance(db: DB, asOf?: string): {
  rows: TrialBalanceRow[]; totalDebit: number; totalCredit: number; balanced: boolean
} {
  const totals = accountTotals(db, { to: asOf })
  const rows = listAccounts(db, { includeInactive: true })
    .map((account) => {
      const t = totals.get(account.id) ?? { debit: 0, credit: 0 }
      return { account, debit: t.debit, credit: t.credit, balance: signedBalance(account.type, t.debit, t.credit) }
    })
    .filter((r) => r.debit !== 0 || r.credit !== 0)

  const totalDebit = rows.reduce((a, r) => a + r.debit, 0)
  const totalCredit = rows.reduce((a, r) => a + r.credit, 0)
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit }
}

/**
 * Should always be empty. If it is not, something wrote journal lines without
 * going through postEntry, and the statements can no longer be trusted --
 * which is exactly the thing a club would otherwise discover at an audit.
 */
export function unbalancedEntries(db: DB): Array<{ id: number; entry_date: string; difference: number }> {
  return db.prepare(
    `SELECT je.id, je.entry_date,
            COALESCE(SUM(jl.debit_cents), 0) - COALESCE(SUM(jl.credit_cents), 0) AS difference
       FROM journal_entry je
       LEFT JOIN journal_line jl ON jl.entry_id = je.id
      WHERE je.deleted_at IS NULL
      GROUP BY je.id
     HAVING difference <> 0`
  ).all() as Array<{ id: number; entry_date: string; difference: number }>
}

// ----------------------------------------------------------------- register
export interface RegisterRow {
  line_id: number
  entry_id: number
  entry_date: string
  payee: string | null
  memo: string | null
  reference: string | null
  source: EntrySource
  debit_cents: number
  credit_cents: number
  cleared_on: string | null
  running_cents: number
  other_accounts: string
}

/** A bank account's transactions in date order with a running balance. */
export function register(db: DB, accountId: number, opts: { from?: string; to?: string } = {}): RegisterRow[] {
  const account = getAccount(db, accountId)
  if (!account) throw new LedgerError('That account does not exist.')

  const where = ['je.deleted_at IS NULL', 'jl.account_id = @accountId']
  const params: Record<string, unknown> = { accountId }
  if (opts.from) { where.push('je.entry_date >= @from'); params.from = opts.from }
  if (opts.to) { where.push('je.entry_date <= @to'); params.to = opts.to }

  const rows = db.prepare(
    `SELECT jl.id AS line_id, je.id AS entry_id, je.entry_date, je.payee, je.reference, je.source,
            COALESCE(jl.memo, je.memo) AS memo,
            jl.debit_cents, jl.credit_cents, jl.cleared_on,
            (SELECT GROUP_CONCAT(a2.name, ', ')
               FROM journal_line jl2 JOIN account a2 ON a2.id = jl2.account_id
              WHERE jl2.entry_id = je.id AND jl2.account_id <> jl.account_id) AS other_accounts
       FROM journal_line jl
       JOIN journal_entry je ON je.id = jl.entry_id
      WHERE ${where.join(' AND ')}
      ORDER BY je.entry_date, je.id, jl.id`
  ).all(params) as Array<Omit<RegisterRow, 'running_cents'>>

  // opening balance is everything before the window, so the running total is
  // the real account balance rather than a balance of the visible rows only
  let running = 0
  if (opts.from) {
    const prior = db.prepare(
      `SELECT COALESCE(SUM(jl.debit_cents), 0) d, COALESCE(SUM(jl.credit_cents), 0) c
         FROM journal_line jl JOIN journal_entry je ON je.id = jl.entry_id
        WHERE je.deleted_at IS NULL AND jl.account_id = ? AND je.entry_date < ?`
    ).get(accountId, opts.from) as { d: number; c: number }
    running = signedBalance(account.type, prior.d, prior.c)
  }

  return rows.map((r) => {
    running += signedBalance(account.type, r.debit_cents, r.credit_cents)
    return { ...r, running_cents: running }
  })
}

export function setCleared(db: DB, lineId: number, clearedOn: string | null): void {
  db.prepare('UPDATE journal_line SET cleared_on = ? WHERE id = ?').run(clearedOn, lineId)
}

// -------------------------------------------------------- opening balances
export interface OpeningBalance {
  account_id: number
  code: string
  name: string
  cents: number
}

export interface OpeningBalances {
  asOf: string | null
  entryId: number | null
  accounts: OpeningBalance[]
}

const EQUITY_CODE = '3000'

function openingEntry(db: DB): { id: number; entry_date: string } | undefined {
  return db.prepare(
    `SELECT id, entry_date FROM journal_entry
      WHERE source = 'opening' AND deleted_at IS NULL
      ORDER BY id LIMIT 1`
  ).get() as { id: number; entry_date: string } | undefined
}

/** Every bank account, with whatever starting balance has been entered so far. */
export function getOpeningBalances(db: DB): OpeningBalances {
  const entry = openingEntry(db)
  const banks = listAccounts(db, { includeInactive: true }).filter((a) => a.is_bank === 1)

  const posted = new Map<number, number>()
  if (entry) {
    for (const l of db.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_line WHERE entry_id = ?')
      .all(entry.id) as Array<{ account_id: number; debit_cents: number; credit_cents: number }>) {
      posted.set(l.account_id, l.debit_cents - l.credit_cents)
    }
  }

  return {
    asOf: entry?.entry_date ?? null,
    entryId: entry?.id ?? null,
    accounts: banks.map((a) => ({
      account_id: a.id, code: a.code, name: a.name, cents: posted.get(a.id) ?? 0
    }))
  }
}

/**
 * Records what was in each account on the day the club started using this app.
 *
 * The other side goes to Opening Balance Equity, so the books balance from the
 * first day without anyone having to understand why. Re-saving replaces the
 * entry rather than stacking a second one on top.
 */
export function setOpeningBalances(
  db: DB, asOf: string, balances: Array<{ account_id: number; cents: number }>
): number | null {
  const equity = db.prepare(
    `SELECT id FROM account WHERE code = ? AND deleted_at IS NULL LIMIT 1`
  ).get(EQUITY_CODE) as { id: number } | undefined
  if (!equity) throw new LedgerError('There is no Opening Balance Equity account to balance against.')

  const nonZero = balances.filter((b) => Math.round(b.cents) !== 0)
  const existing = openingEntry(db)

  if (nonZero.length === 0) {
    if (existing) voidEntry(db, existing.id)
    return null
  }

  const total = nonZero.reduce((a, b) => a + Math.round(b.cents), 0)
  const lines: JournalLineInput[] = nonZero.map((b) => Math.round(b.cents) > 0
    ? { account_id: b.account_id, debit_cents: Math.round(b.cents) }
    : { account_id: b.account_id, credit_cents: -Math.round(b.cents) })

  // An overdrawn club would make the total negative; the equity side flips too.
  lines.push(total >= 0
    ? { account_id: equity.id, credit_cents: total }
    : { account_id: equity.id, debit_cents: -total })

  const input: JournalEntryInput = {
    entry_date: asOf,
    memo: 'Opening balances',
    source: 'opening',
    lines
  }

  if (existing) {
    updateEntry(db, existing.id, input)
    return existing.id
  }
  return postEntry(db, input)
}
