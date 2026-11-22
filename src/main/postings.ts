import type { DB } from './db/connection.ts'
import * as repo from './repo.ts'
import * as L from './ledger.ts'

/**
 * Keeps the books in step with dues collection.
 *
 * Recording a payment on the Dues screen posts the matching journal entry, so
 * the treasurer enters it once instead of keying it again into the ledger --
 * which is the single most common way a club's roster and its books drift
 * apart. The entry is tied to the membership by (source, source_id), and that
 * pair is unique, so re-saving a payment revises the entry rather than posting
 * the income twice.
 */

export interface PostingConfig {
  enabled: boolean
  incomeAccountId: number | null
  receiptsAccountId: number | null
}

export function postingConfig(db: DB): PostingConfig {
  const s = repo.getSettings(db)
  const num = (v: string | undefined): number | null => {
    const n = v ? parseInt(v, 10) : NaN
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return {
    enabled: s['ledger_autopost_dues'] === '1',
    incomeAccountId: num(s['ledger_dues_income_account']),
    receiptsAccountId: num(s['ledger_receipts_account'])
  }
}

function existingEntryId(db: DB, membershipId: number): number | null {
  const row = db.prepare(
    `SELECT id FROM journal_entry
      WHERE source = 'dues' AND source_id = ? AND deleted_at IS NULL`
  ).get(membershipId) as { id: number } | undefined
  return row?.id ?? null
}

export interface PostingResult {
  posted: boolean
  entryId: number | null
  reason?: string
}

/**
 * Call after a membership is created, changed or voided. Safe to call every
 * time: it works out whether an entry should exist and makes reality match.
 */
export function syncDuesPosting(db: DB, membershipId: number): PostingResult {
  const cfg = postingConfig(db)
  const existing = existingEntryId(db, membershipId)

  const membership = db.prepare('SELECT * FROM membership WHERE id = ?').get(membershipId) as
    { id: number; household_id: number; entity_id: number; term_year: number
      amount_paid_cents: number; paid_on: string | null; status: string
      payment_method: string | null; payment_reference: string | null
      deleted_at: string | null } | undefined

  if (!membership) {
    if (existing) L.voidEntry(db, existing)
    return { posted: false, entryId: null, reason: 'That membership no longer exists.' }
  }

  const shouldPost =
    cfg.enabled &&
    membership.deleted_at === null &&
    membership.status === 'paid' &&
    membership.amount_paid_cents > 0

  if (!shouldPost) {
    if (existing) L.voidEntry(db, existing)
    return {
      posted: false,
      entryId: null,
      reason: !cfg.enabled ? 'Automatic posting is switched off.' : undefined
    }
  }

  if (!cfg.incomeAccountId || !cfg.receiptsAccountId) {
    // Refuse rather than guess an account: a payment filed against the wrong
    // account is harder to find later than one that was never filed.
    return {
      posted: false,
      entryId: existing,
      reason: 'Set the dues income and receipts accounts in Setup before payments can be posted.'
    }
  }

  // The membership type's own income account wins; the global setting is only
  // a fallback, so a family payment is not reported as a single membership.
  const typeAccount = (db.prepare(
    `SELECT mt.income_account_id AS id
       FROM membership m JOIN membership_type mt ON mt.id = m.membership_type_id
      WHERE m.id = ?`
  ).get(membershipId) as { id: number | null } | undefined)?.id ?? null

  const incomeAccountId = typeAccount ?? cfg.incomeAccountId
  const household = repo.getHousehold(db, membership.household_id)
  const amount = membership.amount_paid_cents
  const entry: L.JournalEntryInput = {
    entity_id: membership.entity_id,
    entry_date: membership.paid_on ?? new Date().toISOString().slice(0, 10),
    memo: `${membership.term_year} dues -- ${household?.name ?? 'household'}`,
    reference: membership.payment_reference,
    payee: household?.name ?? null,
    source: 'dues',
    source_id: membership.id,
    lines: [
      { account_id: cfg.receiptsAccountId, debit_cents: amount },
      { account_id: incomeAccountId, credit_cents: amount, member_scope: 'member' }
    ]
  }

  if (existing) {
    L.updateEntry(db, existing, entry)
    return { posted: true, entryId: existing }
  }
  return { posted: true, entryId: L.postEntry(db, entry) }
}
