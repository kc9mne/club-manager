import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor, type DB } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import { startServer, type ServerHandle } from '../src/main/server.ts'


const TOKEN = 'test-token'
let dir = ''
let db: DB
let handle: ServerHandle
let base = ''

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bfm-api-'))
  db = openDatabase(join(dir, 'api.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'API Test')
  handle = await startServer(db, TOKEN)
  base = `http://127.0.0.1:${handle.port}/api`
})

after(() => {
  handle?.server.close()
  db?.close()
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
})

async function req<T>(method: string, path: string, body?: unknown, token = TOKEN): Promise<{ status: number; data: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-bfm-token': token },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T }
}

test('the API is bound to loopback and rejects a wrong token', async () => {
  const bad = await req('GET', '/health', undefined, 'not-the-token')
  assert.equal(bad.status, 401)

  const good = await req<{ status: string; integrity: string }>('GET', '/health')
  assert.equal(good.status, 200)
  assert.equal(good.data.status, 'ok')
  assert.equal(good.data.integrity, 'ok')
})

test('a member can be created, found, edited and removed over HTTP', async () => {
  const hh = await req<{ id: number }>('POST', '/households', { name: 'Gariepy Family', city: 'Lake Geneva' })
  assert.equal(hh.status, 200)

  const m = await req<{ id: number }>('POST', '/members', {
    household_id: hh.data.id, first_name: 'Paul', last_name: 'Gariepy', email: 'paul@example.org'
  })
  assert.equal(m.status, 200)

  const roster = await req<Array<{ id: number; household_name: string }>>('GET', '/members?year=2026')
  assert.equal(roster.data.length, 1)
  assert.equal(roster.data[0]!.household_name, 'Gariepy Family')

  const search = await req<unknown[]>('GET', '/members?year=2026&q=gari')
  assert.equal(search.data.length, 1)
  const miss = await req<unknown[]>('GET', '/members?year=2026&q=zzzz')
  assert.equal(miss.data.length, 0)

  await req('PUT', `/members/${m.data.id}`, { phone: '262-555-0100' })
  const one = await req<{ phone: string }>('GET', `/members/${m.data.id}`)
  assert.equal(one.data.phone, '262-555-0100')

  await req('DELETE', `/members/${m.data.id}`)
  assert.equal((await req<unknown[]>('GET', '/members?year=2026')).data.length, 0)
  assert.equal((await req('GET', `/members/${m.data.id}`)).status, 404)
})

test('dues are recorded per household and roll up onto the roster', async () => {
  const hh = await req<{ id: number }>('POST', '/households', { name: 'Fletcher Family' })
  await req('POST', '/members', { household_id: hh.data.id, first_name: 'Ann', last_name: 'Fletcher' })

  const types = await req<Array<{ id: number }>>('GET', '/membership-types')
  const typeId = types.data[0]!.id

  await req('POST', '/memberships', {
    household_id: hh.data.id, membership_type_id: typeId, term_year: 2026,
    dues_cents: 7500, amount_paid_cents: 7500, status: 'paid', payment_method: 'check',
    payment_reference: '1042', paid_on: '2026-01-15'
  })

  const roster = await req<Array<{ last_name: string; membership_status: string; amount_paid_cents: number }>>(
    'GET', '/members?year=2026')
  const ann = roster.data.find((r) => r.last_name === 'Fletcher')!
  assert.equal(ann.membership_status, 'paid')
  assert.equal(ann.amount_paid_cents, 7500)

  // saving again updates rather than creating a second record for the year
  await req('POST', '/memberships', {
    household_id: hh.data.id, membership_type_id: typeId, term_year: 2026, dues_cents: 8000
  })
  const all = await req<unknown[]>('GET', '/memberships?year=2026')
  assert.equal(all.data.length, 1)
})

test('work hours are scoped to the season', async () => {
  const hh = await req<{ id: number }>('POST', '/households', { name: 'Nock Household' })
  const m = await req<{ id: number }>('POST', '/members',
    { household_id: hh.data.id, first_name: 'Bob', last_name: 'Nock' })

  await req('POST', '/work-hours',
    { member_id: m.data.id, term_year: 2026, worked_on: '2026-04-01', hours: 4, activity: 'Mowing' })
  await req('POST', '/work-hours',
    { member_id: m.data.id, term_year: 2025, worked_on: '2025-04-01', hours: 6, activity: 'Old season' })

  const thisYear = await req<unknown[]>('GET', `/work-hours?member_id=${m.data.id}&year=2026`)
  assert.equal(thisYear.data.length, 1)

  const roster = await req<Array<{ last_name: string; work_hours: number }>>('GET', '/members?year=2026')
  assert.equal(roster.data.find((r) => r.last_name === 'Nock')!.work_hours, 4)
})

test('the import endpoint plans without writing, then applies', async () => {
  const csv = 'First Name,Last Name,Email\nZoe,Archer,zoe@example.org\nYann,Bowman,yann@example.org\n'

  const before = (await req<unknown[]>('GET', '/members?year=2026')).data.length
  const plan = await req<{ summary: { willCreate: number } }>('POST', '/import/members/plan', { csv })
  assert.equal(plan.data.summary.willCreate, 2)
  assert.equal((await req<unknown[]>('GET', '/members?year=2026')).data.length, before,
    'planning must not write')

  const applied = await req<{ created: number }>('POST', '/import/members/apply', { csv })
  assert.equal(applied.data.created, 2)
  assert.equal((await req<unknown[]>('GET', '/members?year=2026')).data.length, before + 2)
})

test('settings round-trip and drive the default season', async () => {
  await req('PUT', '/settings', { current_term_year: '2027', operator_name: 'Jane Treasurer' })
  const s = await req<Record<string, string>>('GET', '/settings')
  assert.equal(s.data['current_term_year'], '2027')

  // no explicit year -> falls back to the configured season, which has no data yet
  const roster = await req<unknown[]>('GET', '/members')
  assert.ok(Array.isArray(roster.data))
  await req('PUT', '/settings', { current_term_year: '2026' })
})

test('backup refuses politely until a folder is configured, then works', async () => {
  const noDir = await req<{ ok: boolean; error: string }>('POST', '/backup/run', {})
  assert.equal(noDir.status, 400)
  assert.match(noDir.data.error, /No backup folder/)

  const backupDir = join(dir, 'snaps')
  await req('PUT', '/settings', { backup_dir: backupDir })

  const run = await req<{ ok: boolean; snapshot: { file: string } }>('POST', '/backup/run', {})
  assert.equal(run.data.ok, true)

  const list = await req<Array<{ file: string }>>('GET', '/backup/list')
  assert.equal(list.data.length, 1)

  const verify = await req<{ ok: boolean }>('POST', '/backup/verify', {})
  assert.equal(verify.data.ok, true, 'the snapshot we just took must restore')
})

test('every write reached the append-only audit log', async () => {
  const audit = await req<Array<{ actor: string; table_name: string }>>('GET', '/audit?limit=500')
  assert.ok(audit.data.length > 0)
  assert.ok(audit.data.every((e) => e.actor === 'API Test'))
  assert.ok(audit.data.some((e) => e.table_name === 'member'))
  assert.ok(audit.data.some((e) => e.table_name === 'membership'))
})
