import type { DB } from './db/connection'
import type {
  AuditEntry, Household, Member, MemberRow, Membership, MembershipType, WorkHourEntry
} from '../shared/types'

const NOW = () => new Date().toISOString()

/** Builds a SET clause from whitelisted fields only -- never from raw client keys. */
function patch(db: DB, table: string, id: number, allowed: string[], body: Record<string, unknown>): void {
  const keys = allowed.filter((k) => Object.prototype.hasOwnProperty.call(body, k))
  if (keys.length === 0) return
  const sets = keys.map((k) => `"${k}" = ?`).join(', ')
  const values = keys.map((k) => body[k] as never)
  db.prepare(`UPDATE "${table}" SET ${sets}, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
    .run(...values, NOW(), id)
}

function softDelete(db: DB, table: string, id: number): void {
  db.prepare(`UPDATE "${table}" SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`)
    .run(NOW(), NOW(), id)
}

// ------------------------------------------------------------------ settings
export function getSettings(db: DB): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM app_setting').all() as Array<{ key: string; value: string }>
  return Object.fromEntries(rows.map((r) => [r.key, r.value]))
}

export function setSettings(db: DB, values: Record<string, string>): void {
  const up = db.prepare(
    'INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
  db.transaction(() => {
    for (const [k, v] of Object.entries(values)) up.run(k, String(v))
  })()
}

export function currentTermYear(db: DB): number {
  const v = getSettings(db)['current_term_year']
  const n = v ? parseInt(v, 10) : NaN
  return Number.isFinite(n) ? n : new Date().getFullYear()
}

// ---------------------------------------------------------- membership types
export function listMembershipTypes(db: DB, includeInactive = false): MembershipType[] {
  return db.prepare(
    `SELECT id, name, description, annual_dues_cents, required_work_hours,
            covers_household, sort_order, active, income_account_id
       FROM membership_type
      WHERE deleted_at IS NULL ${includeInactive ? '' : 'AND active = 1'}
      ORDER BY sort_order, name`
  ).all() as MembershipType[]
}

export function createMembershipType(db: DB, b: Record<string, unknown>): number {
  const info = db.prepare(
    `INSERT INTO membership_type (name, description, annual_dues_cents, required_work_hours,
                                  covers_household, sort_order, active)
     VALUES (@name, @description, @annual_dues_cents, @required_work_hours,
             @covers_household, @sort_order, @active)`
  ).run({
    name: b.name,
    description: b.description ?? null,
    annual_dues_cents: b.annual_dues_cents ?? 0,
    required_work_hours: b.required_work_hours ?? 0,
    covers_household: b.covers_household ? 1 : 0,
    sort_order: b.sort_order ?? 0,
    active: b.active === undefined ? 1 : b.active ? 1 : 0
  })
  return Number(info.lastInsertRowid)
}

export function updateMembershipType(db: DB, id: number, b: Record<string, unknown>): void {
  patch(db, 'membership_type', id,
    ['name', 'description', 'annual_dues_cents', 'required_work_hours',
     'covers_household', 'sort_order', 'active', 'income_account_id'], b)
}

// ---------------------------------------------------------------- households
export function listHouseholds(db: DB): Household[] {
  return db.prepare('SELECT * FROM household WHERE deleted_at IS NULL ORDER BY name').all() as Household[]
}

export function getHousehold(db: DB, id: number): Household | undefined {
  return db.prepare('SELECT * FROM household WHERE id = ? AND deleted_at IS NULL').get(id) as Household | undefined
}

export function createHousehold(db: DB, b: Record<string, unknown>): number {
  const info = db.prepare(
    `INSERT INTO household (name, address1, address2, city, state, postal_code, phone, email, notes)
     VALUES (@name, @address1, @address2, @city, @state, @postal_code, @phone, @email, @notes)`
  ).run({
    name: b.name,
    address1: b.address1 ?? null,
    address2: b.address2 ?? null,
    city: b.city ?? null,
    state: b.state ?? 'WI',
    postal_code: b.postal_code ?? null,
    phone: b.phone ?? null,
    email: b.email ?? null,
    notes: b.notes ?? null
  })
  return Number(info.lastInsertRowid)
}

export function updateHousehold(db: DB, id: number, b: Record<string, unknown>): void {
  patch(db, 'household', id,
    ['name', 'address1', 'address2', 'city', 'state', 'postal_code', 'phone', 'email', 'notes'], b)
}

/** Soft-deletes the household and everyone in it, in one transaction. */
export function deleteHousehold(db: DB, id: number): void {
  db.transaction(() => {
    const members = db.prepare('SELECT id FROM member WHERE household_id = ? AND deleted_at IS NULL')
      .all(id) as Array<{ id: number }>
    for (const m of members) softDelete(db, 'member', m.id)
    softDelete(db, 'household', id)
  })()
}

// ------------------------------------------------------------------- members
export interface MemberQuery {
  termYear: number
  q?: string
  status?: string
}

export function listMembers(db: DB, opts: MemberQuery): MemberRow[] {
  const year = opts.termYear || new Date().getFullYear()
  const where: string[] = ['m.deleted_at IS NULL']
  const params: Record<string, unknown> = { year }

  if (opts.q) {
    where.push(`(m.first_name LIKE @q OR m.last_name LIKE @q OR m.email LIKE @q
                 OR m.member_number LIKE @q OR h.name LIKE @q)`)
    params.q = `%${opts.q}%`
  }
  if (opts.status) {
    where.push('m.status = @status')
    params.status = opts.status
  }

  return db.prepare(
    `SELECT m.*, h.name AS household_name,
            ms.status AS membership_status, mt.name AS membership_type_name,
            ms.dues_cents, ms.amount_paid_cents,
            COALESCE(mt.required_work_hours, 0) AS required_hours,
            COALESCE(wh.hours, 0) AS work_hours
       FROM member m
       JOIN household h ON h.id = m.household_id
       LEFT JOIN membership ms
              ON ms.household_id = m.household_id AND ms.term_year = @year AND ms.deleted_at IS NULL
       LEFT JOIN membership_type mt ON mt.id = ms.membership_type_id
       LEFT JOIN (SELECT member_id, SUM(hours) AS hours
                    FROM work_hour_entry
                   WHERE term_year = @year AND deleted_at IS NULL
                   GROUP BY member_id) wh ON wh.member_id = m.id
      WHERE ${where.join(' AND ')}
      ORDER BY m.last_name, m.first_name`
  ).all(params) as MemberRow[]
}

export function getMember(db: DB, id: number): Member | undefined {
  return db.prepare('SELECT * FROM member WHERE id = ? AND deleted_at IS NULL').get(id) as Member | undefined
}

export function createMember(db: DB, b: Record<string, unknown>): number {
  const info = db.prepare(
    `INSERT INTO member (household_id, member_number, first_name, last_name, email, phone,
                         date_of_birth, is_primary, status, nfaa_number, joined_on, notes)
     VALUES (@household_id, @member_number, @first_name, @last_name, @email, @phone,
             @date_of_birth, @is_primary, @status, @nfaa_number, @joined_on, @notes)`
  ).run({
    household_id: b.household_id,
    member_number: b.member_number ?? null,
    first_name: b.first_name,
    last_name: b.last_name,
    email: b.email ?? null,
    phone: b.phone ?? null,
    date_of_birth: b.date_of_birth ?? null,
    is_primary: b.is_primary ? 1 : 0,
    status: b.status ?? 'active',
    nfaa_number: b.nfaa_number ?? null,
    joined_on: b.joined_on ?? null,
    notes: b.notes ?? null
  })
  return Number(info.lastInsertRowid)
}

export function updateMember(db: DB, id: number, b: Record<string, unknown>): void {
  patch(db, 'member', id,
    ['household_id', 'member_number', 'first_name', 'last_name', 'email', 'phone',
     'date_of_birth', 'is_primary', 'status', 'nfaa_number', 'joined_on', 'notes'], b)
}

export function deleteMember(db: DB, id: number): void {
  softDelete(db, 'member', id)
}

// --------------------------------------------------------------- memberships
export function listMemberships(db: DB, termYear: number): Membership[] {
  return db.prepare(
    'SELECT * FROM membership WHERE term_year = ? AND deleted_at IS NULL ORDER BY id'
  ).all(termYear) as Membership[]
}

export function getMembership(db: DB, householdId: number, termYear: number): Membership | undefined {
  return db.prepare(
    'SELECT * FROM membership WHERE household_id = ? AND term_year = ? AND deleted_at IS NULL'
  ).get(householdId, termYear) as Membership | undefined
}

/** Creates or updates the household's dues record for a given year. */
export function upsertMembership(db: DB, b: Record<string, unknown>): number {
  const householdId = Number(b.household_id)
  const termYear = Number(b.term_year)
  const existing = getMembership(db, householdId, termYear)

  if (existing) {
    patch(db, 'membership', existing.id,
      ['membership_type_id', 'dues_cents', 'amount_paid_cents', 'paid_on',
       'payment_method', 'payment_reference', 'status', 'notes'], b)
    return existing.id
  }

  const info = db.prepare(
    `INSERT INTO membership (household_id, membership_type_id, entity_id, term_year, dues_cents,
                             amount_paid_cents, paid_on, payment_method, payment_reference, status, notes)
     VALUES (@household_id, @membership_type_id, @entity_id, @term_year, @dues_cents,
             @amount_paid_cents, @paid_on, @payment_method, @payment_reference, @status, @notes)`
  ).run({
    household_id: householdId,
    membership_type_id: b.membership_type_id,
    entity_id: b.entity_id ?? 1,
    term_year: termYear,
    dues_cents: b.dues_cents ?? 0,
    amount_paid_cents: b.amount_paid_cents ?? 0,
    paid_on: b.paid_on ?? null,
    payment_method: b.payment_method ?? null,
    payment_reference: b.payment_reference ?? null,
    status: b.status ?? 'pending',
    notes: b.notes ?? null
  })
  return Number(info.lastInsertRowid)
}

export function voidMembership(db: DB, id: number): void {
  softDelete(db, 'membership', id)
}

// ---------------------------------------------------------------- work hours
export function listWorkHours(db: DB, memberId: number, termYear: number): WorkHourEntry[] {
  return db.prepare(
    `SELECT * FROM work_hour_entry
      WHERE member_id = ? AND term_year = ? AND deleted_at IS NULL
      ORDER BY worked_on DESC, id DESC`
  ).all(memberId, termYear) as WorkHourEntry[]
}

export function createWorkHours(db: DB, b: Record<string, unknown>): number {
  const info = db.prepare(
    `INSERT INTO work_hour_entry (member_id, term_year, worked_on, hours, activity,
                                  approved_by, approved_at, notes)
     VALUES (@member_id, @term_year, @worked_on, @hours, @activity,
             @approved_by, @approved_at, @notes)`
  ).run({
    member_id: b.member_id,
    term_year: b.term_year,
    worked_on: b.worked_on,
    hours: b.hours,
    activity: b.activity,
    approved_by: b.approved_by ?? null,
    approved_at: b.approved_at ?? null,
    notes: b.notes ?? null
  })
  return Number(info.lastInsertRowid)
}

export function deleteWorkHours(db: DB, id: number): void {
  softDelete(db, 'work_hour_entry', id)
}

// --------------------------------------------------------------------- audit
export function auditForRow(db: DB, table: string, rowId: number): AuditEntry[] {
  return db.prepare(
    'SELECT * FROM audit_log WHERE table_name = ? AND row_id = ? ORDER BY id DESC'
  ).all(table, rowId) as AuditEntry[]
}

export function recentAudit(db: DB, limit = 200): AuditEntry[] {
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as AuditEntry[]
}
