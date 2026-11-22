import type { DB } from './db/connection'
import * as repo from './repo.ts'

export type CsvRow = Record<string, string>

/**
 * RFC4180-ish parser: handles quoted fields, embedded commas and newlines,
 * doubled quotes, and CRLF. Written out rather than pulled from a dependency
 * because a club roster is exactly the kind of file with a "Smith, Jr." in it.
 */
export function parseCsv(text: string): CsvRow[] {
  const src = text.replace(/^﻿/, '')
  const rows: string[][] = []
  let field = ''
  let row: string[] = []
  let inQuotes = false

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else { inQuotes = false }
      } else {
        field += c
      }
      continue
    }
    if (c === '"') { inQuotes = true; continue }
    if (c === ',') { row.push(field); field = ''; continue }
    if (c === '\r') continue
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue }
    field += c
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row) }

  const header = rows.shift()
  if (!header) return []
  const keys = header.map((h) => h.trim())

  return rows
    .filter((r) => r.some((v) => v.trim() !== ''))
    .map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])))
}

export type FieldName =
  | 'first_name' | 'last_name' | 'email' | 'phone' | 'member_number' | 'nfaa_number'
  | 'household_name' | 'address1' | 'city' | 'state' | 'postal_code'
  | 'joined_on' | 'date_of_birth' | 'status' | 'notes'

const ALIASES: Record<FieldName, string[]> = {
  first_name: ['firstname', 'first', 'fname', 'givenname'],
  last_name: ['lastname', 'last', 'lname', 'surname', 'familyname'],
  email: ['email', 'emailaddress', 'e-mail'],
  phone: ['phone', 'phonenumber', 'telephone', 'cell', 'mobile', 'homephone'],
  member_number: ['membernumber', 'memberno', 'memberid', 'number', 'id'],
  nfaa_number: ['nfaa', 'nfaanumber', 'nfaaid'],
  household_name: ['household', 'householdname', 'family', 'familyname'],
  address1: ['address', 'address1', 'street', 'streetaddress', 'mailingaddress'],
  city: ['city', 'town'],
  state: ['state', 'st'],
  postal_code: ['zip', 'zipcode', 'postalcode', 'postcode'],
  joined_on: ['joined', 'joinedon', 'joindate', 'datejoined', 'membersince'],
  date_of_birth: ['dob', 'dateofbirth', 'birthdate', 'birthday'],
  status: ['status', 'memberstatus'],
  notes: ['notes', 'note', 'comment', 'comments']
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Best-effort column guess. The UI shows it and lets the operator correct it. */
export function guessMapping(columns: string[]): Partial<Record<FieldName, string>> {
  const out: Partial<Record<FieldName, string>> = {}
  for (const [field, aliases] of Object.entries(ALIASES) as Array<[FieldName, string[]]>) {
    const hit = columns.find((c) => aliases.includes(norm(c)))
    if (hit) out[field] = hit
  }
  // A single "Name" column is common; treat it as last, first or first last.
  if (!out.first_name && !out.last_name) {
    const nameCol = columns.find((c) => norm(c) === 'name' || norm(c) === 'fullname')
    if (nameCol) out.last_name = nameCol
  }
  return out
}

export interface PlannedRow {
  line: number
  action: 'create' | 'skip'
  member: Record<string, unknown>
  householdName: string
  issues: string[]
}

export interface ImportPlan {
  columns: string[]
  mapping: Partial<Record<FieldName, string>>
  rows: PlannedRow[]
  summary: { total: number; willCreate: number; willSkip: number; newHouseholds: number }
}

const VALID_STATUS = new Set(['active', 'lapsed', 'resigned', 'deceased', 'honorary'])

/** Accepts common US spreadsheet date shapes, returns ISO or null. */
export function normalizeDate(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v)
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(v)
  if (m) {
    let year = m[3]!
    if (year.length === 2) year = Number(year) > 50 ? `19${year}` : `20${year}`
    return `${year}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`
  }
  return null
}

function splitName(raw: string): { first: string; last: string } {
  const v = raw.trim()
  if (v.includes(',')) {
    const [last = '', first = ''] = v.split(',', 2).map((s) => s.trim())
    return { first, last }
  }
  const parts = v.split(/\s+/)
  if (parts.length === 1) return { first: '', last: parts[0] ?? '' }
  return { first: parts.slice(0, -1).join(' '), last: parts.at(-1) ?? '' }
}

/**
 * Produces the full plan without writing anything. Nothing is imported until
 * the operator has seen this and said yes.
 */
export function planMemberImport(
  db: DB,
  rows: CsvRow[],
  providedMapping: Partial<Record<FieldName, string>>
): ImportPlan {
  const columns = rows.length > 0 ? Object.keys(rows[0]!) : []
  const mapping = Object.keys(providedMapping).length > 0 ? providedMapping : guessMapping(columns)
  const get = (r: CsvRow, f: FieldName): string => {
    const col = mapping[f]
    return col ? (r[col] ?? '').trim() : ''
  }

  const existingNumbers = new Set(
    (db.prepare('SELECT member_number FROM member WHERE member_number IS NOT NULL AND deleted_at IS NULL')
      .all() as Array<{ member_number: string }>).map((r) => r.member_number)
  )
  const seenNumbers = new Set<string>()
  const householdNames = new Set<string>()

  const planned: PlannedRow[] = rows.map((r, i) => {
    const issues: string[] = []
    // Tracked explicitly rather than inferred from the wording of `issues`:
    // matching on your own message text silently stops working the moment
    // someone rephrases it.
    let blocking = false
    let first = get(r, 'first_name')
    let last = get(r, 'last_name')

    // single-column name: only the last_name slot was mapped
    if (!first && last && !mapping.first_name) {
      const s = splitName(last)
      first = s.first
      last = s.last
    }
    if (!last) {
      issues.push('No last name - this row cannot be imported.')
      blocking = true
    }

    const email = get(r, 'email')
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      issues.push(`Email "${email}" does not look valid - it will be imported as-is.`)
    }

    const memberNumber = get(r, 'member_number')
    if (memberNumber) {
      if (existingNumbers.has(memberNumber)) {
        issues.push(`Member number ${memberNumber} already belongs to someone in the club.`)
        blocking = true
      } else if (seenNumbers.has(memberNumber)) {
        // Letting this through would violate the unique index at apply time and
        // roll back the entire import, losing every good row with it.
        issues.push(`Member number ${memberNumber} appears more than once in this file.`)
        blocking = true
      }
      seenNumbers.add(memberNumber)
    }

    const joinedRaw = get(r, 'joined_on')
    const joined = normalizeDate(joinedRaw)
    if (joinedRaw && !joined) issues.push(`Join date "${joinedRaw}" was not recognised and will be left blank.`)

    const dobRaw = get(r, 'date_of_birth')
    const dob = normalizeDate(dobRaw)
    if (dobRaw && !dob) issues.push(`Birth date "${dobRaw}" was not recognised and will be left blank.`)

    const statusRaw = get(r, 'status').toLowerCase()
    const status = VALID_STATUS.has(statusRaw) ? statusRaw : 'active'
    if (statusRaw && !VALID_STATUS.has(statusRaw)) {
      issues.push(`Status "${statusRaw}" is not one we use - importing as Active.`)
    }

    // Explicit household column groups people; otherwise each person gets their
    // own household. Guessing families from addresses silently merges the wrong
    // people, and un-merging later is worse than merging by hand now.
    const householdName = get(r, 'household_name') || `${last}, ${first}`.replace(/,\s*$/, '')
    householdNames.add(householdName)

    return {
      line: i + 2, // +1 for zero-index, +1 for the header row
      action: blocking ? 'skip' : 'create',
      householdName,
      member: {
        first_name: first,
        last_name: last,
        email: email || null,
        phone: get(r, 'phone') || null,
        member_number: memberNumber || null,
        nfaa_number: get(r, 'nfaa_number') || null,
        joined_on: joined,
        date_of_birth: dob,
        status,
        notes: get(r, 'notes') || null,
        _address1: get(r, 'address1') || null,
        _city: get(r, 'city') || null,
        _state: get(r, 'state') || 'WI',
        _postal_code: get(r, 'postal_code') || null
      },
      issues
    }
  })

  return {
    columns,
    mapping,
    rows: planned,
    summary: {
      total: planned.length,
      willCreate: planned.filter((p) => p.action === 'create').length,
      willSkip: planned.filter((p) => p.action === 'skip').length,
      newHouseholds: householdNames.size
    }
  }
}

export interface ImportResult {
  created: number
  skipped: number
  householdsCreated: number
}

/** Applies the plan in a single transaction: all of it lands, or none of it does. */
export function applyMemberImport(db: DB, plan: ImportPlan): ImportResult {
  let created = 0
  let householdsCreated = 0

  const run = db.transaction(() => {
    const byName = new Map<string, number>()
    for (const h of repo.listHouseholds(db)) byName.set(h.name, h.id)

    for (const row of plan.rows) {
      if (row.action !== 'create') continue
      const m = row.member as Record<string, unknown>

      let householdId = byName.get(row.householdName)
      if (householdId === undefined) {
        householdId = repo.createHousehold(db, {
          name: row.householdName,
          address1: m._address1,
          city: m._city,
          state: m._state,
          postal_code: m._postal_code,
          phone: m.phone,
          email: m.email
        })
        byName.set(row.householdName, householdId)
        householdsCreated++
      }

      repo.createMember(db, {
        household_id: householdId,
        first_name: m.first_name,
        last_name: m.last_name,
        email: m.email,
        phone: m.phone,
        member_number: m.member_number,
        nfaa_number: m.nfaa_number,
        joined_on: m.joined_on,
        date_of_birth: m.date_of_birth,
        status: m.status,
        notes: m.notes,
        is_primary: 1
      })
      created++
    }
  })

  run()
  return { created, skipped: plan.summary.willSkip, householdsCreated }
}
