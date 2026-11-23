// The forgotten-PIN path end to end: the HTTP routes the sign-in screen calls,
// and the file the club actually goes and reads a year later.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor, type DB } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import { startServer, type ServerHandle } from '../src/main/server.ts'
import { writeRecoveryFile, RECOVERY_FILENAME } from '../src/main/recoveryFile.ts'
import * as A from '../src/main/auth.ts'

const TOKEN = 'test-token'
let dir = ''
let db: DB
let handle: ServerHandle
let base = ''

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cm-recovery-'))
  db = openDatabase(join(dir, 'r.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'Recovery Test')
  handle = await startServer(db, TOKEN, 0, { dataDir: dir })
  base = `http://127.0.0.1:${handle.port}/api`
})

after(() => {
  handle?.server.close()
  db?.close()
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
})

async function req<T>(method: string, path: string, body?: unknown, session?: string):
  Promise<{ status: number; data: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-bfm-token': TOKEN,
      ...(session ? { 'x-bfm-session': session } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T }
}

test('the file says the code, and says plainly what it is not for', () => {
  const code = A.newRecoveryCode()
  const path = writeRecoveryFile(dir, code)

  assert.equal(path, join(dir, RECOVERY_FILENAME))
  assert.ok(existsSync(path))
  const text = readFileSync(path, 'utf8')

  assert.ok(text.includes(code), 'the code itself has to be in it')
  assert.ok(text.includes('Forgotten your PIN?'), 'it should name the button to press')
  // The club must not be left believing this is what protects the records.
  assert.ok(/not encrypted/i.test(text))
  assert.ok(/second copy/i.test(text), 'it should push for a copy off this computer')
  // Opened in Notepad on Windows, so it needs CRLF or it is one long line.
  assert.ok(text.includes('\r\n'))
})

test('the whole forgotten-PIN journey, over the real routes', async () => {
  // A club with one treasurer and nobody else -- the case with no way back in.
  const first = await req<{ id: number }>('POST', '/auth/first-user',
    { name: 'Jane Novak', pin: '1234' })
  assert.equal(first.status, 200)
  const jane = first.data.id

  // The sign-in screen asks whether there is any point offering the link.
  const before = await req<{ exists: boolean }>('GET', '/auth/recovery')
  assert.equal(before.data.exists, false, 'nothing has made a code in this test yet')

  // Startup is what makes it -- and only once.
  const code = A.ensureRecoveryCode(db)
  assert.ok(code)
  assert.equal(A.ensureRecoveryCode(db), null)

  const now = await req<{ exists: boolean; lockedUntil: string | null }>('GET', '/auth/recovery')
  assert.equal(now.data.exists, true)
  assert.equal(now.data.lockedUntil, null)

  // Nothing resembling the code may come back from that unauthenticated route.
  assert.equal(JSON.stringify(now.data).includes(code), false)

  // She has forgotten 1234.
  const failed = await req<{ error: string }>('POST', '/auth/signin', { user_id: jane, pin: '0000' })
  assert.equal(failed.status, 401)

  // A wrong code gets her nowhere.
  const wrong = await req<{ error: string }>('POST', '/auth/recover',
    { user_id: jane, code: 'AAAA-BBBB-CCCC-DDDD', pin: '5678' })
  assert.equal(wrong.status, 401)
  assert.match(wrong.data.error, /not right/)

  // The right one, typed the way it comes off paper.
  const ok = await req<{ name: string }>('POST', '/auth/recover',
    { user_id: jane, code: code.toLowerCase().replace(/-/g, ' '), pin: '5678' })
  assert.equal(ok.status, 200)
  assert.equal(ok.data.name, 'Jane Novak')

  // And she is back in -- with the new PIN, not straight through.
  const back = await req<{ token: string; role: string }>('POST', '/auth/signin',
    { user_id: jane, pin: '5678' })
  assert.equal(back.status, 200)
  assert.equal(back.data.role, 'treasurer')
  const session = back.data.token

  // Making a new code needs a treasurer, and rewrites the file.
  const anon = await req('POST', '/recovery/new', {})
  assert.equal(anon.status, 401, 'a stranger must not be able to roll the code over')

  const made = await req<{ code: string; path: string }>('POST', '/recovery/new', {}, session)
  assert.equal(made.status, 200)
  assert.notEqual(made.data.code, code)
  assert.ok(readFileSync(made.data.path, 'utf8').includes(made.data.code))

  // The old code is dead the moment the new one exists.
  const stale = await req<{ error: string }>('POST', '/auth/recover',
    { user_id: jane, code, pin: '1111' })
  assert.equal(stale.status, 401)

  // And the use of it is on the record.
  const log = await req<Array<{ actor: string; table_name: string }>>(
    'GET', '/audit?limit=200', undefined, session)
  assert.ok(log.data.some((r) => r.actor === 'recovery code' && r.table_name === 'app_user'),
    'a PIN reset that went round the treasurer is exactly what the log is for')
})
