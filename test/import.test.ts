import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import { parseCsv, guessMapping, normalizeDate, planMemberImport, applyMemberImport }
  from '../src/main/import.ts'
import * as repo from '../src/main/repo.ts'


function withDb<T>(fn: (db: ReturnType<typeof openDatabase>) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'bfm-imp-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'Importer')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

test('CSV parser handles quotes, embedded commas and CRLF', () => {
  const csv = 'First,Last,Notes\r\nPaul,Gariepy,"Likes 3D, and field"\r\n"Ann","Fletcher","Said ""hello"" once"\r\n'
  const rows = parseCsv(csv)
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.Notes, 'Likes 3D, and field')
  assert.equal(rows[1]!.Notes, 'Said "hello" once')
  assert.equal(rows[1]!.First, 'Ann')
})

test('CSV parser handles newlines inside quoted fields and a BOM', () => {
  const csv = '﻿Name,Note\n"Smith, Jr.","line one\nline two"\n'
  const rows = parseCsv(csv)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.Name, 'Smith, Jr.')
  assert.equal(rows[0]!.Note, 'line one\nline two')
})

test('CSV parser drops blank rows and tolerates a missing trailing newline', () => {
  const rows = parseCsv('A,B\n1,2\n\n3,4')
  assert.deepEqual(rows.map((r) => r.A), ['1', '3'])
})

test('column guessing copes with the names spreadsheets actually use', () => {
  const m = guessMapping(['First Name', 'Last Name', 'E-Mail', 'Phone #', 'Zip Code', 'Member Since'])
  assert.equal(m.first_name, 'First Name')
  assert.equal(m.last_name, 'Last Name')
  assert.equal(m.email, 'E-Mail')
  assert.equal(m.postal_code, 'Zip Code')
  assert.equal(m.joined_on, 'Member Since')
})

test('date normalisation accepts common US spreadsheet shapes', () => {
  assert.equal(normalizeDate('3/7/2019'), '2019-03-07')
  assert.equal(normalizeDate('03-07-2019'), '2019-03-07')
  assert.equal(normalizeDate('2019-3-7'), '2019-03-07')
  assert.equal(normalizeDate('7/4/85'), '1985-07-04')
  assert.equal(normalizeDate('7/4/22'), '2022-07-04')
  assert.equal(normalizeDate('sometime in 1998'), null)
  assert.equal(normalizeDate(''), null)
})

test('planning writes nothing and reports what would happen', () => {
  withDb((db) => {
    const csv = 'First Name,Last Name,Email\nPaul,Gariepy,paul@example.org\nAnn,Fletcher,ann@example.org\n'
    const plan = planMemberImport(db, parseCsv(csv), {})

    assert.equal(plan.summary.total, 2)
    assert.equal(plan.summary.willCreate, 2)
    assert.equal(plan.summary.newHouseholds, 2)
    assert.equal(repo.listMembers(db, { termYear: 2026 }).length, 0, 'planning must not write')
  })
})

test('plan flags bad data without refusing the whole file', () => {
  withDb((db) => {
    const csv = [
      'First Name,Last Name,Email,Status,Member Since',
      'Paul,Gariepy,not-an-email,active,3/7/2019',
      'Ann,,ann@example.org,active,',
      'Bob,Nock,bob@example.org,wizard,banana'
    ].join('\n')
    const plan = planMemberImport(db, parseCsv(csv), {})

    assert.equal(plan.rows[0]!.action, 'create')
    assert.match(plan.rows[0]!.issues[0]!, /does not look valid/)

    assert.equal(plan.rows[1]!.action, 'skip', 'no last name is not importable')

    assert.equal(plan.rows[2]!.action, 'create')
    assert.equal(plan.rows[2]!.member.status, 'active', 'unknown status falls back')
    assert.ok(plan.rows[2]!.issues.some((s) => /not recognised/.test(s)))

    assert.equal(plan.summary.willCreate, 2)
    assert.equal(plan.summary.willSkip, 1)
  })
})

test('duplicate member numbers are caught against the file and the database', () => {
  withDb((db) => {
    const hh = repo.createHousehold(db, { name: 'Existing' })
    repo.createMember(db, { household_id: hh, first_name: 'Old', last_name: 'Timer', member_number: 'A-100' })

    const csv = 'First Name,Last Name,Member Number\nNew,Guy,A-100\nDupe,One,B-200\nDupe,Two,B-200\n'
    const plan = planMemberImport(db, parseCsv(csv), {})

    assert.equal(plan.rows[0]!.action, 'skip')
    assert.match(plan.rows[0]!.issues[0]!, /already belongs to someone/)
    assert.equal(plan.rows[1]!.action, 'create')
    assert.equal(plan.rows[2]!.action, 'skip')
    assert.match(plan.rows[2]!.issues[0]!, /more than once in this file/)
  })
})

test('a household column groups people; without it everyone stands alone', () => {
  withDb((db) => {
    const grouped = planMemberImport(db, parseCsv(
      'First Name,Last Name,Household\nPaul,Gariepy,Gariepy Family\nSam,Gariepy,Gariepy Family\n'), {})
    assert.equal(grouped.summary.newHouseholds, 1)

    const ungrouped = planMemberImport(db, parseCsv(
      'First Name,Last Name\nPaul,Gariepy\nSam,Gariepy\n'), {})
    assert.equal(ungrouped.summary.newHouseholds, 2, 'never guess families from surnames')
  })
})

test('a single Name column is split into first and last', () => {
  withDb((db) => {
    // the comma must be quoted -- unquoted it is a field separator, not part of the name
    const plan = planMemberImport(db, parseCsv('Name\n"Gariepy, Paul"\nAnn Fletcher\n'), {})
    assert.equal(plan.rows[0]!.member.first_name, 'Paul')
    assert.equal(plan.rows[0]!.member.last_name, 'Gariepy')
    assert.equal(plan.rows[1]!.member.first_name, 'Ann')
    assert.equal(plan.rows[1]!.member.last_name, 'Fletcher')
  })
})

test('apply creates members and households, and reuses an existing household', () => {
  withDb((db) => {
    repo.createHousehold(db, { name: 'Gariepy Family' })

    const csv = 'First Name,Last Name,Household,City\nPaul,Gariepy,Gariepy Family,Lake Geneva\n'
      + 'Ann,Fletcher,Fletcher Family,Walworth\n'
    const plan = planMemberImport(db, parseCsv(csv), {})
    const res = applyMemberImport(db, plan)

    assert.equal(res.created, 2)
    assert.equal(res.householdsCreated, 1, 'the existing household is reused, not duplicated')
    assert.equal(repo.listHouseholds(db).length, 2)

    const roster = repo.listMembers(db, { termYear: 2026 })
    assert.deepEqual(roster.map((m) => m.last_name).sort(), ['Fletcher', 'Gariepy'])
    assert.equal(roster.find((m) => m.last_name === 'Gariepy')!.household_name, 'Gariepy Family')
  })
})

test('an import is all-or-nothing', () => {
  withDb((db) => {
    const plan = planMemberImport(db, parseCsv('First Name,Last Name\nA,One\nB,Two\n'), {})
    // corrupt the second row so createMember throws mid-transaction
    ;(plan.rows[1]!.member as Record<string, unknown>).status = 'not-a-valid-status'

    assert.throws(() => applyMemberImport(db, plan))
    assert.equal(repo.listMembers(db, { termYear: 2026 }).length, 0,
      'a failure part-way through must leave nothing behind')
    assert.equal(repo.listHouseholds(db).length, 0)
  })
})

test('imported rows land in the audit trail like any other change', () => {
  withDb((db) => {
    const plan = planMemberImport(db, parseCsv('First Name,Last Name\nPaul,Gariepy\n'), {})
    applyMemberImport(db, plan)

    const member = repo.listMembers(db, { termYear: 2026 })[0]!
    const trail = repo.auditForRow(db, 'member', member.id)
    assert.equal(trail.length, 1)
    assert.equal(trail[0]!.action, 'insert')
    assert.equal(trail[0]!.actor, 'Importer')
  })
})
