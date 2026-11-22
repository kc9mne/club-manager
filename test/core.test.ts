import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor, integrityProblem } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import { createSnapshot, listSnapshots, verifySnapshot, selectForDeletion, type Snapshot }
  from '../src/main/backup.ts'
import * as repo from '../src/main/repo.ts'


function freshDb(dir: string) {
  const db = openDatabase(join(dir, 'test.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'Test Operator')
  return db
}

// Best-effort: if the body threw before closing the database, Windows holds the
// file and rmSync raises EPERM -- which would replace the real failure with a
// misleading one. Leaking a temp dir is the cheaper mistake.
const cleanup = (dir: string) => {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
}

function withTmp<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'bfm-'))
  try { return fn(dir) } finally { cleanup(dir) }
}

/** Separate from withTmp: a sync finally would delete the directory while the
 *  async body still holds the database open, which on Windows throws EPERM. */
async function withTmpAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'bfm-'))
  try { return await fn(dir) } finally { cleanup(dir) }
}

test('migrations apply once and are idempotent', () => {
  withTmp((dir) => {
    const db = openDatabase(join(dir, 'm.db'))
    const first = applyMigrations(db, MIGRATIONS)
    assert.deepEqual(first.applied, MIGRATIONS.map((m) => m.version), 'all of them, in order')
    assert.equal(first.version, MIGRATIONS.length)

    const second = applyMigrations(db, MIGRATIONS)
    assert.deepEqual(second.applied, [], 're-running must be a no-op')
    assert.equal(second.version, MIGRATIONS.length)
    assert.equal(integrityProblem(db), null)
    db.close()
  })
})

test('seed does not invent dues amounts', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const types = repo.listMembershipTypes(db)
    assert.ok(types.length >= 5)
    assert.ok(types.every((t) => t.annual_dues_cents === 0),
      'seeded dues must be 0 so an unconfigured install cannot bill a wrong amount')
    assert.equal(repo.getSettings(db)['setup_complete'], '0')
    db.close()
  })
})

test('audit trail captures insert, update and soft delete', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'Gariepy' })
    const id = repo.createMember(db, { household_id: hh, first_name: 'Paul', last_name: 'Gariepy' })

    repo.updateMember(db, id, { email: 'paul@example.org' })
    repo.deleteMember(db, id)

    const trail = repo.auditForRow(db, 'member', id)
    assert.equal(trail.length, 3, 'insert + update + soft-delete update')
    assert.deepEqual(trail.map((e) => e.action), ['update', 'update', 'insert'])
    assert.ok(trail.every((e) => e.actor === 'Test Operator'))

    const insert = trail[2]!
    assert.equal(insert.before_json, null)
    assert.equal(JSON.parse(insert.after_json!).first_name, 'Paul')

    const update = trail[1]!
    assert.equal(JSON.parse(update.before_json!).email, null)
    assert.equal(JSON.parse(update.after_json!).email, 'paul@example.org')

    // the soft delete is recoverable from the trail, which is the whole point
    assert.equal(JSON.parse(trail[0]!.after_json!).deleted_at === null, false)
    db.close()
  })
})

test('audit_log rejects tampering', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'X' })
    repo.createMember(db, { household_id: hh, first_name: 'A', last_name: 'B' })

    assert.throws(() => db.prepare('UPDATE audit_log SET actor = ?').run('nobody'), /append-only/)
    assert.throws(() => db.prepare('DELETE FROM audit_log').run(), /append-only/)
    db.close()
  })
})

test('soft-deleted members leave the roster but keep their history', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'Household' })
    const a = repo.createMember(db, { household_id: hh, first_name: 'Keep', last_name: 'Me' })
    const b = repo.createMember(db, { household_id: hh, first_name: 'Drop', last_name: 'Me' })

    repo.deleteMember(db, b)
    const roster = repo.listMembers(db, { termYear: 2026 })
    assert.deepEqual(roster.map((m) => m.id), [a])
    assert.equal(repo.getMember(db, b), undefined)
    assert.ok(repo.auditForRow(db, 'member', b).length > 0, 'history survives the delete')
    db.close()
  })
})

test('deleting a household takes its members with it, atomically', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'Family' })
    repo.createMember(db, { household_id: hh, first_name: 'One', last_name: 'F' })
    repo.createMember(db, { household_id: hh, first_name: 'Two', last_name: 'F' })

    repo.deleteHousehold(db, hh)
    assert.equal(repo.listMembers(db, { termYear: 2026 }).length, 0)
    assert.equal(repo.listHouseholds(db).length, 0)
    db.close()
  })
})

test('one live membership per household per year, but voiding frees the slot', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'H' })
    const type = repo.listMembershipTypes(db)[0]!

    const first = repo.upsertMembership(db,
      { household_id: hh, membership_type_id: type.id, term_year: 2026, dues_cents: 7500 })

    // upsert updates rather than duplicating
    const again = repo.upsertMembership(db,
      { household_id: hh, membership_type_id: type.id, term_year: 2026, dues_cents: 8000 })
    assert.equal(again, first)
    assert.equal(repo.listMemberships(db, 2026).length, 1)
    assert.equal(repo.getMembership(db, hh, 2026)!.dues_cents, 8000)

    repo.voidMembership(db, first)
    const replacement = repo.upsertMembership(db,
      { household_id: hh, membership_type_id: type.id, term_year: 2026, dues_cents: 9000 })
    assert.notEqual(replacement, first, 'a voided year must not block re-entry')
    assert.equal(repo.listMemberships(db, 2026).length, 1)
    db.close()
  })
})

test('roster rolls up dues status and work hours for the term year', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'H' })
    const m = repo.createMember(db, { household_id: hh, first_name: 'Work', last_name: 'Er' })
    const type = repo.listMembershipTypes(db)[0]!

    repo.upsertMembership(db, {
      household_id: hh, membership_type_id: type.id, term_year: 2026,
      dues_cents: 7500, amount_paid_cents: 7500, status: 'paid'
    })
    repo.createWorkHours(db, { member_id: m, term_year: 2026, worked_on: '2026-04-01', hours: 3.5, activity: 'Mowing' })
    repo.createWorkHours(db, { member_id: m, term_year: 2026, worked_on: '2026-05-02', hours: 2, activity: 'Targets' })
    repo.createWorkHours(db, { member_id: m, term_year: 2025, worked_on: '2025-05-02', hours: 9, activity: 'Prior year' })

    const row = repo.listMembers(db, { termYear: 2026 })[0]!
    assert.equal(row.membership_status, 'paid')
    assert.equal(row.dues_cents, 7500)
    assert.equal(row.work_hours, 5.5, 'only the requested term year counts')

    const prior = repo.listMembers(db, { termYear: 2025 })[0]!
    assert.equal(prior.work_hours, 9)
    assert.equal(prior.membership_status, null, 'no dues record for 2025')
    db.close()
  })
})

test('roster search matches people and households', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const h1 = repo.createHousehold(db, { name: 'Fletcher Family' })
    const h2 = repo.createHousehold(db, { name: 'Nock Household' })
    repo.createMember(db, { household_id: h1, first_name: 'Ann', last_name: 'Fletcher' })
    repo.createMember(db, { household_id: h2, first_name: 'Bob', last_name: 'Nock' })

    assert.equal(repo.listMembers(db, { termYear: 2026, q: 'fletch' }).length, 1)
    assert.equal(repo.listMembers(db, { termYear: 2026, q: 'Household' }).length, 1)
    assert.equal(repo.listMembers(db, { termYear: 2026, q: 'zzz' }).length, 0)
    db.close()
  })
})

test('patch ignores fields that are not whitelisted', () => {
  withTmp((dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'H' })
    const m = repo.createMember(db, { household_id: hh, first_name: 'A', last_name: 'B' })

    repo.updateMember(db, m, { first_name: 'Changed', id: 999, created_at: 'hacked', bogus: 1 })
    const after = repo.getMember(db, m)!
    assert.equal(after.first_name, 'Changed')
    assert.equal(after.id, m, 'id must not be reassignable through a patch')
    assert.notEqual(after.created_at, 'hacked')
    db.close()
  })
})

test('snapshot is consistent, verifiable, and mirrored', async () => {
  await withTmpAsync(async (dir) => {
    const db = freshDb(dir)
    const hh = repo.createHousehold(db, { name: 'Backup Test' })
    repo.createMember(db, { household_id: hh, first_name: 'Snap', last_name: 'Shot' })

    const backupDir = join(dir, 'backups')
    const mirrorDir = join(dir, 'cloud')
    const res = await createSnapshot(db, { dir: backupDir, mirrorDir })

    assert.equal(res.ok, true, res.error)
    assert.ok(res.snapshot)
    assert.equal(verifySnapshot(res.snapshot!.path), null)
    assert.ok(existsSync(join(mirrorDir, res.snapshot!.file)), 'mirror copy written')

    // the snapshot really contains the data, not an empty shell
    const restored = openDatabase(res.snapshot!.path)
    assert.equal((restored.prepare('SELECT COUNT(*) c FROM member').get() as { c: number }).c, 1)
    restored.close()
    db.close()
  })
})

test('a corrupt snapshot is rejected rather than kept', () => {
  withTmp((dir) => {
    const junk = join(dir, 'clubmanager-20260101-000000.db')
    writeFileSync(junk, 'this is not a database')
    assert.notEqual(verifySnapshot(junk), null, 'garbage must not verify')
  })
})

test('rotation keeps the rolling window plus one per month', () => {
  const at = (iso: string): Snapshot =>
    ({ file: `clubmanager-${iso}.db`, path: `/b/${iso}`, takenAt: new Date(iso), bytes: 1 })

  // newest first, as listSnapshots returns them
  const snaps = [
    at('2026-09-20T10:00:00'), at('2026-09-19T10:00:00'), at('2026-09-18T10:00:00'),
    at('2026-09-17T10:00:00'), at('2026-09-16T10:00:00'), at('2026-09-15T10:00:00'),
    at('2026-08-31T10:00:00'), at('2026-08-01T10:00:00'),
    at('2026-07-15T10:00:00'),
    at('2025-12-05T10:00:00')
  ]

  const doomed = selectForDeletion(snaps, 5, 12).map((s) => s.path)
  // 5 newest survive
  assert.ok(!doomed.includes('/b/2026-09-16T10:00:00'))
  // newest of each older month survives
  assert.ok(!doomed.includes('/b/2026-08-31T10:00:00'))
  assert.ok(!doomed.includes('/b/2026-07-15T10:00:00'))
  assert.ok(!doomed.includes('/b/2025-12-05T10:00:00'))
  // the redundant one inside an already-covered month goes
  assert.ok(doomed.includes('/b/2026-08-01T10:00:00'))
  assert.ok(doomed.includes('/b/2026-09-15T10:00:00'))
})

test('rotation with a short monthly tier still honours the rolling window', () => {
  const at = (iso: string): Snapshot =>
    ({ file: `x-${iso}.db`, path: `/b/${iso}`, takenAt: new Date(iso), bytes: 1 })
  const snaps = [at('2026-09-20T10:00:00'), at('2026-08-20T10:00:00'), at('2026-07-20T10:00:00')]
  const doomed = selectForDeletion(snaps, 2, 0).map((s) => s.path)
  assert.deepEqual(doomed, ['/b/2026-07-20T10:00:00'])
})

test('backup refuses to run without a configured folder', async () => {
  await withTmpAsync(async (dir) => {
    const db = freshDb(dir)
    const res = await createSnapshot(db, { dir: '' })
    assert.equal(res.ok, false)
    assert.match(res.error!, /No backup folder/)
    db.close()
  })
})

test('listSnapshots ignores files that are not snapshots', async () => {
  await withTmpAsync(async (dir) => {
    const db = freshDb(dir)
    const backupDir = join(dir, 'b')
    await createSnapshot(db, { dir: backupDir })
    writeFileSync(join(backupDir, 'notes.txt'), 'hello')
    assert.equal(listSnapshots(backupDir).length, 1)
    db.close()
  })
})
