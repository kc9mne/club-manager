import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { openDatabase, setAuditActor, type DB } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { ALL_MIGRATIONS as MIGRATIONS } from './helpers.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import * as A from '../src/main/auth.ts'

function withDb<T>(fn: (db: DB) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cm-auth-'))
  const db = openDatabase(join(dir, 't.db'))
  applyMigrations(db, MIGRATIONS)
  installAuditTriggers(db)
  setAuditActor(db, 'system')
  try { return fn(db) } finally {
    db.close()
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch { /* ignore */ }
  }
}

// ------------------------------------------------------------- capabilities
test('each role gets exactly the access it should', () => {
  assert.equal(A.can('treasurer', 'admin'), true)
  assert.equal(A.can('treasurer', 'books:write'), true)

  assert.equal(A.can('officer', 'members:write'), true)
  assert.equal(A.can('officer', 'payments:write'), true)
  assert.equal(A.can('officer', 'reports:read'), true)
  assert.equal(A.can('officer', 'books:write'), false, 'an officer cannot restructure the books')
  assert.equal(A.can('officer', 'admin'), false)

  assert.equal(A.can('volunteer', 'hours:write'), true)
  assert.equal(A.can('volunteer', 'payments:write'), true)
  assert.equal(A.can('volunteer', 'members:write'), false)
  assert.equal(A.can('volunteer', 'books:write'), false)
  assert.equal(A.can('volunteer', 'admin'), false)
})

// --------------------------------------------------------------- PIN safety
test('the PIN itself is never stored', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane Novak', 'treasurer', '4821')
    const row = db.prepare('SELECT * FROM app_user WHERE id = ?').get(id) as Record<string, unknown>

    assert.ok(row.pin_hash, 'a hash is stored')
    assert.ok(row.pin_salt, 'with a salt')
    assert.notEqual(row.pin_hash, '4821')
    assert.equal(JSON.stringify(row).includes('4821'), false, 'the PIN appears nowhere on the row')
  })
})

test('the same PIN hashes differently for two people', () => {
  withDb((db) => {
    const a = A.createUser(db, 'A', 'volunteer', '1234')
    const b = A.createUser(db, 'B', 'volunteer', '1234')
    const ha = db.prepare('SELECT pin_hash FROM app_user WHERE id = ?').get(a) as { pin_hash: string }
    const hb = db.prepare('SELECT pin_hash FROM app_user WHERE id = ?').get(b) as { pin_hash: string }
    assert.notEqual(ha.pin_hash, hb.pin_hash, 'per-user salt, so one cracked PIN is not two')
  })
})

test('PIN hashes never reach the audit log', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane', 'treasurer', '4821')
    A.setPin(db, id, '9876')

    const entries = db.prepare('SELECT before_json, after_json FROM audit_log WHERE table_name = ?')
      .all('app_user') as Array<{ before_json: string | null; after_json: string | null }>
    assert.ok(entries.length > 0, 'user changes are audited')

    const blob = JSON.stringify(entries)
    assert.equal(blob.includes('pin_hash'), false)
    assert.equal(blob.includes('pin_salt'), false)
    assert.equal(blob.includes('9876'), false)
    assert.ok(blob.includes('Jane'), 'but the useful part is still recorded')
  })
})

test('a PIN has to be four to eight digits', () => {
  withDb((db) => {
    assert.throws(() => A.createUser(db, 'X', 'volunteer', '123'), /4 to 8 digits/)
    assert.throws(() => A.createUser(db, 'Y', 'volunteer', '123456789'), /4 to 8 digits/)
    assert.throws(() => A.createUser(db, 'Z', 'volunteer', 'abcd'), /4 to 8 digits/)
    assert.equal(A.isValidPin('4821'), true)
    assert.equal(A.isValidPin('48213456'), true)
  })
})

// ----------------------------------------------------------------- sign-in
test('the right PIN signs in and the wrong one does not', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane Novak', 'treasurer', '4821')

    const session = A.signIn(db, id, '4821')
    assert.equal(session.name, 'Jane Novak')
    assert.equal(session.role, 'treasurer')
    assert.ok(session.token.length >= 32)
    assert.ok(session.capabilities.includes('admin'))

    assert.equal(A.sessionFor(session.token)?.userId, id)
    assert.equal(A.sessionFor('not-a-token'), undefined)

    assert.throws(() => A.signIn(db, id, '0000'), /not right/)
    A.clearSessions()
  })
})

test('five wrong PINs locks the account for a while', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane', 'treasurer', '4821')

    for (let i = 0; i < 4; i++) {
      assert.throws(() => A.signIn(db, id, '0000'), /not right/)
    }
    assert.throws(() => A.signIn(db, id, '0000'), /Try again in a few minutes/)

    // locked out even with the correct PIN
    assert.throws(() => A.signIn(db, id, '4821'), /Try again in a few minutes/)

    const row = db.prepare('SELECT locked_until FROM app_user WHERE id = ?').get(id) as { locked_until: string }
    assert.ok(row.locked_until > new Date().toISOString())
  })
})

test('a successful sign-in clears the failure count', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane', 'treasurer', '4821')
    assert.throws(() => A.signIn(db, id, '0000'))
    assert.throws(() => A.signIn(db, id, '0000'))

    A.signIn(db, id, '4821')
    const row = db.prepare('SELECT failed_attempts, last_seen_at FROM app_user WHERE id = ?')
      .get(id) as { failed_attempts: number; last_seen_at: string }
    assert.equal(row.failed_attempts, 0)
    assert.ok(row.last_seen_at)
    A.clearSessions()
  })
})

test('someone switched off cannot sign in, and neither can a person with no PIN', () => {
  withDb((db) => {
    const boss = A.createUser(db, 'Boss', 'treasurer', '1111')
    const gone = A.createUser(db, 'Gone', 'volunteer', '2222')
    A.updateUser(db, gone, { active: 0 })
    assert.throws(() => A.signIn(db, gone, '2222'), /no longer set up/)

    const fresh = A.createUser(db, 'Fresh', 'volunteer')
    assert.throws(() => A.signIn(db, fresh, '0000'), /No PIN has been set/)
    assert.ok(boss)
  })
})

test('signing out invalidates the token', () => {
  withDb((db) => {
    const id = A.createUser(db, 'Jane', 'treasurer', '4821')
    const s = A.signIn(db, id, '4821')
    assert.ok(A.sessionFor(s.token))
    A.signOut(s.token)
    assert.equal(A.sessionFor(s.token), undefined)
  })
})

// --------------------------------------------------------- locking yourself out
test('the last treasurer cannot be demoted or switched off', () => {
  withDb((db) => {
    const jane = A.createUser(db, 'Jane', 'treasurer', '1111')
    A.createUser(db, 'Helper', 'volunteer', '2222')

    assert.throws(() => A.updateUser(db, jane, { role: 'volunteer' }), /only treasurer/)
    assert.throws(() => A.updateUser(db, jane, { active: 0 }), /only treasurer/)
    assert.throws(() => A.deleteUser(db, jane), /only treasurer/)

    // once there are two, the first can step down
    const dave = A.createUser(db, 'Dave', 'treasurer', '3333')
    A.updateUser(db, jane, { role: 'officer' })
    assert.equal(A.listUsers(db).find((u) => u.id === jane)!.role, 'officer')
    assert.ok(dave)
  })
})

test('the user list never exposes hashes', () => {
  withDb((db) => {
    A.createUser(db, 'Jane', 'treasurer', '4821')
    const users = A.listUsers(db)
    assert.equal(users.length, 1)
    assert.equal(users[0]!.hasPin, true, 'the UI is told a PIN exists')
    const keys = Object.keys(users[0] as object)
    assert.equal(keys.includes('pin_hash'), false)
    assert.equal(keys.includes('pin_salt'), false)
    assert.equal(/[0-9a-f]{32,}/.test(JSON.stringify(users)), false,
      'nothing hash-shaped leaks into what the renderer receives')
  })
})

test('a fresh database has nobody in it', () => {
  withDb((db) => {
    assert.equal(A.userCount(db), 0, 'first run has to create the treasurer')
    assert.deepEqual(A.listUsers(db), [])
  })
})

// ---------------------------------------------------------- recovery code
test('a recovery code is made once and then left alone', () => {
  withDb((db) => {
    const first = A.ensureRecoveryCode(db)
    assert.ok(first, 'a fresh database should get a code')
    assert.match(first, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)

    // Every later start must leave the code the club has written down alone.
    assert.equal(A.ensureRecoveryCode(db), null)
    assert.equal(A.recoveryState(db).exists, true)
  })
})

test('the code avoids the characters people misread off paper', () => {
  for (let i = 0; i < 200; i++) {
    assert.doesNotMatch(A.newRecoveryCode(), /[OIL1052BZS8]/,
      'O/0, I/1/L, S/5, B/8 and Z/2 get mistyped')
  }
})

test('codes do not repeat', () => {
  const seen = new Set(Array.from({ length: 500 }, () => A.newRecoveryCode()))
  assert.equal(seen.size, 500)
})

test('the plaintext code is never stored anywhere', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const row = db.prepare('SELECT * FROM club_recovery WHERE id = 1').get() as Record<string, unknown>
    for (const v of Object.values(row)) {
      assert.notEqual(String(v), code)
      assert.notEqual(String(v), A.normalizeRecoveryCode(code))
    }
  })
})

test('the right code resets a forgotten PIN, and the new one works', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane Novak', 'treasurer', '1234')

    // She has forgotten 1234 entirely.
    assert.throws(() => A.signIn(db, id, '9999'), /not right/)

    const who = A.redeemRecoveryCode(db, id, code, '5678')
    assert.equal(who.name, 'Jane Novak')

    // Redeeming must not hand back a session -- the new PIN still gets typed.
    const session = A.signIn(db, id, '5678')
    assert.equal(session.role, 'treasurer')
    assert.throws(() => A.signIn(db, id, '1234'), /not right/)
  })
})

test('dashes, spaces and lower case are all forgiven', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    const mangled = code.replace(/-/g, ' ').toLowerCase()
    A.redeemRecoveryCode(db, id, mangled, '4321')
    assert.ok(A.signIn(db, id, '4321'))
  })
})

test('a locked-out treasurer is let back in, not left locked', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    for (let i = 0; i < 5; i++) { try { A.signIn(db, id, '0000') } catch { /* expected */ } }
    assert.throws(() => A.signIn(db, id, '1234'), /few minutes/)

    A.redeemRecoveryCode(db, id, code, '2468')
    // Resetting the PIN has to clear the lockout too, or recovery achieves nothing.
    assert.ok(A.signIn(db, id, '2468'))
  })
})

test('a wrong code changes nothing, and five of them lock recovery out', () => {
  withDb((db) => {
    A.ensureRecoveryCode(db)
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')

    for (let i = 0; i < 4; i++) {
      assert.throws(() => A.redeemRecoveryCode(db, id, 'AAAA-BBBB-CCCC-DDDD', '5678'),
        /code was not right/)
    }
    // The original PIN must survive every failed attempt.
    assert.ok(A.signIn(db, id, '1234'))

    assert.throws(() => A.redeemRecoveryCode(db, id, 'AAAA-BBBB-CCCC-DDDD', '5678'),
      /quarter of an hour/)
    assert.ok(A.recoveryState(db).lockedUntil)
  })
})

test('the lockout survives the right code -- no guessing then slipping in', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    for (let i = 0; i < 5; i++) {
      try { A.redeemRecoveryCode(db, id, 'AAAA-BBBB-CCCC-DDDD', '5678') } catch { /* expected */ }
    }
    assert.throws(() => A.redeemRecoveryCode(db, id, code, '5678'), /quarter of an hour/)
    assert.ok(A.signIn(db, id, '1234'))
  })
})

test('a bad new PIN is refused before the code is even checked', () => {
  withDb((db) => {
    A.ensureRecoveryCode(db)
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    assert.throws(() => A.redeemRecoveryCode(db, id, 'AAAA-BBBB-CCCC-DDDD', '12'), /4 to 8 digits/)
    // Rejecting it must not have burned an attempt.
    assert.equal(A.recoveryState(db).lockedUntil, null)
  })
})

test('a new code replaces the old one', () => {
  withDb((db) => {
    const old = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    const fresh = A.regenerateRecoveryCode(db)
    assert.notEqual(fresh, old)
    assert.throws(() => A.redeemRecoveryCode(db, id, old, '5678'), /not right/)
    A.redeemRecoveryCode(db, id, fresh, '5678')
    assert.ok(A.signIn(db, id, '5678'))
  })
})

test('a new code clears a standing lockout', () => {
  withDb((db) => {
    A.ensureRecoveryCode(db)
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    for (let i = 0; i < 5; i++) {
      try { A.redeemRecoveryCode(db, id, 'AAAA-BBBB-CCCC-DDDD', '5678') } catch { /* expected */ }
    }
    const fresh = A.regenerateRecoveryCode(db)
    A.redeemRecoveryCode(db, id, fresh, '5678')
    assert.ok(A.signIn(db, id, '5678'))
  })
})

test('the code cannot be used on somebody who is switched off', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const keep = A.createUser(db, 'Jane', 'treasurer', '1234')
    const gone = A.createUser(db, 'Old Helper', 'volunteer', '1111')
    A.updateUser(db, gone, { active: 0 })
    assert.throws(() => A.redeemRecoveryCode(db, gone, code, '5678'), /no longer set up/)
    assert.ok(keep)
  })
})

test('nothing about the recovery code reaches the audit log', () => {
  withDb((db) => {
    const code = A.ensureRecoveryCode(db)!
    const id = A.createUser(db, 'Jane', 'treasurer', '1234')
    setAuditActor(db, 'recovery code')
    A.redeemRecoveryCode(db, id, code, '5678')

    // The audit log is append-only, readable from the Activity screen and
    // copied into every backup -- no credential belongs in it.
    const rows = db.prepare('SELECT * FROM audit_log').all() as Array<Record<string, unknown>>
    const dump = JSON.stringify(rows)
    assert.equal(dump.includes('club_recovery'), false)
    assert.equal(dump.includes(code), false)
    assert.equal(dump.includes(A.normalizeRecoveryCode(code)), false)
    assert.equal(dump.includes('5678'), false)

    // But the PIN change itself is there, and says what did it.
    assert.ok(rows.some((r) => r['table_name'] === 'app_user' && r['actor'] === 'recovery code'))
  })
})
