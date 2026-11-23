import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { DB } from './db/connection.ts'

/**
 * Named users with a PIN.
 *
 * What this is for: attributing every change to a real person, and keeping a
 * volunteer who is taking money at the gate out of the chart of accounts.
 *
 * What it is NOT: protection against someone holding the laptop. The database
 * is not encrypted and the backups are plain files. Physical control of the
 * machine is still the real safeguard, and the club should be told so plainly
 * rather than left to assume otherwise.
 */

export type Role = 'treasurer' | 'officer' | 'volunteer'

export interface User {
  id: number
  name: string
  role: Role
  active: 0 | 1
  hasPin: boolean
  last_seen_at: string | null
}

export type Capability =
  | 'members:write'
  | 'hours:write'
  | 'payments:write'
  | 'books:write'
  | 'reports:read'
  | 'admin'

const ROLE_CAPABILITIES: Record<Role, Capability[]> = {
  // everything, including the chart of accounts, backups, users and setup
  treasurer: ['members:write', 'hours:write', 'payments:write', 'books:write', 'reports:read', 'admin'],
  // a secretary or president: the roster and the money coming in, and can read
  // the statements, but cannot restructure the books or change settings
  officer: ['members:write', 'hours:write', 'payments:write', 'reports:read'],
  // someone helping at an event
  volunteer: ['hours:write', 'payments:write']
}

export function capabilitiesOf(role: Role): Capability[] {
  return ROLE_CAPABILITIES[role] ?? []
}

export function can(role: Role, capability: Capability): boolean {
  return capabilitiesOf(role).includes(capability)
}

export const ROLE_LABEL: Record<Role, string> = {
  treasurer: 'Treasurer - full access',
  officer: 'Officer - members, hours and payments',
  volunteer: 'Volunteer - hours and payments'
}

// --------------------------------------------------------------- PIN hashing
const KEYLEN = 64
const MAX_ATTEMPTS = 5
const LOCKOUT_MINUTES = 5

export class AuthError extends Error {}

export function isValidPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin)
}

function hashPin(pin: string, salt: string): string {
  return scryptSync(pin, salt, KEYLEN).toString('hex')
}

/** Constant-time compare, so a wrong PIN cannot be narrowed down by timing. */
function pinMatches(pin: string, salt: string, expected: string): boolean {
  const actual = Buffer.from(hashPin(pin, salt), 'hex')
  const want = Buffer.from(expected, 'hex')
  if (actual.length !== want.length) return false
  return timingSafeEqual(actual, want)
}

// ---------------------------------------------------------------- user CRUD
interface UserRow {
  id: number
  name: string
  role: Role
  pin_hash: string | null
  pin_salt: string | null
  failed_attempts: number
  locked_until: string | null
  last_seen_at: string | null
  active: 0 | 1
}

const publicUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  role: r.role,
  active: r.active,
  hasPin: r.pin_hash !== null,
  last_seen_at: r.last_seen_at
})

export function listUsers(db: DB, includeInactive = false): User[] {
  const rows = db.prepare(
    `SELECT * FROM app_user WHERE deleted_at IS NULL ${includeInactive ? '' : 'AND active = 1'}
      ORDER BY CASE role WHEN 'treasurer' THEN 0 WHEN 'officer' THEN 1 ELSE 2 END, name`
  ).all() as UserRow[]
  return rows.map(publicUser)
}

export function userCount(db: DB): number {
  return (db.prepare('SELECT COUNT(*) c FROM app_user WHERE deleted_at IS NULL').get() as { c: number }).c
}

export function createUser(db: DB, name: string, role: Role, pin?: string): number {
  const clean = name.trim()
  if (!clean) throw new AuthError('A name is needed.')
  if (pin !== undefined && !isValidPin(pin)) {
    throw new AuthError('A PIN must be 4 to 8 digits.')
  }
  const salt = pin ? randomBytes(16).toString('hex') : null
  const info = db.prepare(
    `INSERT INTO app_user (name, role, pin_hash, pin_salt) VALUES (?, ?, ?, ?)`
  ).run(clean, role, pin && salt ? hashPin(pin, salt) : null, salt)
  return Number(info.lastInsertRowid)
}

export function setPin(db: DB, userId: number, pin: string): void {
  if (!isValidPin(pin)) throw new AuthError('A PIN must be 4 to 8 digits.')
  const salt = randomBytes(16).toString('hex')
  db.prepare(
    `UPDATE app_user
        SET pin_hash = ?, pin_salt = ?, failed_attempts = 0, locked_until = NULL, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`
  ).run(hashPin(pin, salt), salt, new Date().toISOString(), userId)
}

export function updateUser(db: DB, id: number, patch: { name?: string; role?: Role; active?: 0 | 1 }): void {
  const keys = Object.keys(patch) as Array<keyof typeof patch>
  if (keys.length === 0) return

  // Never let the last treasurer be demoted or switched off -- that locks
  // everyone out of the books with no way back in.
  if (patch.role !== undefined || patch.active === 0) {
    const current = db.prepare('SELECT role FROM app_user WHERE id = ? AND deleted_at IS NULL')
      .get(id) as { role: Role } | undefined
    if (current?.role === 'treasurer') {
      const others = (db.prepare(
        `SELECT COUNT(*) c FROM app_user
          WHERE role = 'treasurer' AND active = 1 AND deleted_at IS NULL AND id <> ?`
      ).get(id) as { c: number }).c
      if (others === 0) {
        throw new AuthError('This is the only treasurer. Make someone else a treasurer first.')
      }
    }
  }

  db.prepare(
    `UPDATE app_user SET ${keys.map((k) => `"${k}" = ?`).join(', ')}, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`
  ).run(...keys.map((k) => patch[k] as never), new Date().toISOString(), id)
}

export function deleteUser(db: DB, id: number): void {
  updateUser(db, id, { active: 0 })   // reuses the last-treasurer guard
  db.prepare('UPDATE app_user SET deleted_at = ?, updated_at = ? WHERE id = ?')
    .run(new Date().toISOString(), new Date().toISOString(), id)
}

// ------------------------------------------------------------------ sign-in
export interface Session {
  token: string
  userId: number
  name: string
  role: Role
  capabilities: Capability[]
}

const sessions = new Map<string, Session>()

export function signIn(db: DB, userId: number, pin: string): Session {
  const row = db.prepare('SELECT * FROM app_user WHERE id = ? AND deleted_at IS NULL AND active = 1')
    .get(userId) as UserRow | undefined
  if (!row) throw new AuthError('That person is no longer set up to use this app.')

  if (row.locked_until && row.locked_until > new Date().toISOString()) {
    throw new AuthError('Too many wrong PINs. Try again in a few minutes.')
  }
  if (!row.pin_hash || !row.pin_salt) throw new AuthError('No PIN has been set for this person yet.')

  if (!pinMatches(pin, row.pin_salt, row.pin_hash)) {
    const attempts = row.failed_attempts + 1
    const lockUntil = attempts >= MAX_ATTEMPTS
      ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString()
      : null
    db.prepare('UPDATE app_user SET failed_attempts = ?, locked_until = ? WHERE id = ?')
      .run(attempts, lockUntil, userId)
    // Deliberately vague: saying which part was wrong helps nobody but a guesser.
    throw new AuthError(lockUntil
      ? 'Too many wrong PINs. Try again in a few minutes.'
      : 'That PIN was not right.')
  }

  db.prepare('UPDATE app_user SET failed_attempts = 0, locked_until = NULL, last_seen_at = ? WHERE id = ?')
    .run(new Date().toISOString(), userId)

  const session: Session = {
    token: randomBytes(24).toString('hex'),
    userId: row.id,
    name: row.name,
    role: row.role,
    capabilities: capabilitiesOf(row.role)
  }
  sessions.set(session.token, session)
  return session
}

export function sessionFor(token: string | undefined): Session | undefined {
  return token ? sessions.get(token) : undefined
}

export function signOut(token: string): void {
  sessions.delete(token)
}

/** Used by tests and at shutdown; sessions are in memory only and never persisted. */
export function clearSessions(): void {
  sessions.clear()
}

// --------------------------------------------------------- recovery code
/**
 * The way back in when the only treasurer forgets their PIN.
 *
 * One code per club, not per person: it exists for the case where nobody can
 * reach the user admin screen at all. Using it resets one person's PIN; it
 * does not sign anybody in, so the new PIN still has to be typed.
 *
 * Why not a plain "reset my PIN" button on the sign-in screen: the PIN's only
 * real job is keeping a helper taking payments at an event out of the chart of
 * accounts, and a button anyone at the keyboard could press would remove it.
 */

/** No O/0, I/1/L, S/5, B/8, Z/2 -- these get read off paper and mistyped. */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679'
const CODE_GROUPS = 4
const CODE_GROUP_LEN = 4
const RECOVERY_MAX_ATTEMPTS = 5
const RECOVERY_LOCKOUT_MINUTES = 15

interface RecoveryRow {
  code_hash: string
  code_salt: string
  failed_attempts: number
  locked_until: string | null
  created_at: string
  last_used_at: string | null
}

/**
 * Rejection sampling rather than `% alphabet.length`: 256 is not a multiple of
 * 25, so plain modulo would make the first six letters measurably likelier.
 */
export function newRecoveryCode(): string {
  const n = CODE_GROUPS * CODE_GROUP_LEN
  const limit = 256 - (256 % CODE_ALPHABET.length)
  const chars: string[] = []
  while (chars.length < n) {
    for (const b of randomBytes(n)) {
      if (b >= limit) continue
      chars.push(CODE_ALPHABET[b % CODE_ALPHABET.length] as string)
      if (chars.length === n) break
    }
  }
  return Array.from({ length: CODE_GROUPS }, (_, g) =>
    chars.slice(g * CODE_GROUP_LEN, (g + 1) * CODE_GROUP_LEN).join('')).join('-')
}

/** Dashes, spaces and case are all forgiven -- it gets copied off paper. */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

const codeMatches = (code: string, salt: string, expected: string): boolean => {
  const actual = Buffer.from(scryptSync(normalizeRecoveryCode(code), salt, KEYLEN).toString('hex'), 'hex')
  const want = Buffer.from(expected, 'hex')
  if (actual.length !== want.length) return false
  return timingSafeEqual(actual, want)
}

const recoveryRow = (db: DB): RecoveryRow | undefined =>
  db.prepare('SELECT * FROM club_recovery WHERE id = 1').get() as RecoveryRow | undefined

function storeRecoveryCode(db: DB, code: string): void {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(normalizeRecoveryCode(code), salt, KEYLEN).toString('hex')
  db.prepare(
    `INSERT INTO club_recovery (id, code_hash, code_salt, failed_attempts, locked_until)
     VALUES (1, ?, ?, 0, NULL)
     ON CONFLICT(id) DO UPDATE SET
       code_hash = excluded.code_hash, code_salt = excluded.code_salt,
       failed_attempts = 0, locked_until = NULL,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  ).run(hash, salt)
}

export interface RecoveryState {
  exists: boolean
  lockedUntil: string | null
  createdAt: string | null
  lastUsedAt: string | null
}

export function recoveryState(db: DB): RecoveryState {
  const row = recoveryRow(db)
  return {
    exists: row !== undefined,
    lockedUntil: row?.locked_until ?? null,
    createdAt: row?.created_at ?? null,
    lastUsedAt: row?.last_used_at ?? null
  }
}

/**
 * Called on every start. Returns the plaintext only on the run that creates it,
 * so the caller can write it down somewhere; after that it is unrecoverable and
 * a new one has to be made instead. An install that predates this gets a code
 * on first launch of the new version rather than being left with no way back in.
 */
export function ensureRecoveryCode(db: DB): string | null {
  if (recoveryRow(db)) return null
  const code = newRecoveryCode()
  storeRecoveryCode(db, code)
  return code
}

/** Replaces the code, invalidating the old one and any copy of it. */
export function regenerateRecoveryCode(db: DB): string {
  const code = newRecoveryCode()
  storeRecoveryCode(db, code)
  return code
}

/**
 * Sets a new PIN for one person on proof of the recovery code. Deliberately
 * does not return a session: knowing the code should get the treasurer to the
 * sign-in screen with a PIN that works, not straight into the books.
 */
export function redeemRecoveryCode(db: DB, userId: number, code: string, newPin: string): { name: string } {
  const row = recoveryRow(db)
  if (!row) throw new AuthError('This club has no recovery code set up.')

  if (row.locked_until && row.locked_until > new Date().toISOString()) {
    throw new AuthError('Too many wrong codes. Try again in a quarter of an hour.')
  }
  if (!isValidPin(newPin)) throw new AuthError('A PIN must be 4 to 8 digits.')

  const person = db.prepare(
    `SELECT id, name FROM app_user WHERE id = ? AND deleted_at IS NULL AND active = 1`
  ).get(userId) as { id: number; name: string } | undefined
  if (!person) throw new AuthError('That person is no longer set up to use this app.')

  if (!codeMatches(code, row.code_salt, row.code_hash)) {
    const attempts = row.failed_attempts + 1
    const lockUntil = attempts >= RECOVERY_MAX_ATTEMPTS
      ? new Date(Date.now() + RECOVERY_LOCKOUT_MINUTES * 60_000).toISOString()
      : null
    db.prepare('UPDATE club_recovery SET failed_attempts = ?, locked_until = ? WHERE id = 1')
      .run(attempts, lockUntil)
    throw new AuthError(lockUntil
      ? 'Too many wrong codes. Try again in a quarter of an hour.'
      : 'That recovery code was not right.')
  }

  setPin(db, userId, newPin)
  db.prepare(
    `UPDATE club_recovery
        SET failed_attempts = 0, locked_until = NULL,
            last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = 1`
  ).run()
  return { name: person.name }
}
