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
