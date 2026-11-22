import Database from 'better-sqlite3'
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DB } from './db/connection'

export interface Snapshot {
  file: string
  path: string
  takenAt: Date
  bytes: number
}

export interface SnapshotResult {
  ok: boolean
  snapshot?: Snapshot
  error?: string
  pruned: string[]
}

const PREFIX = 'clubmanager-'
const SUFFIX = '.db'

function stamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function parseStamp(file: string): Date | null {
  const m = /^clubmanager-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/.exec(file)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  return new Date(+y!, +mo! - 1, +d!, +h!, +mi!, +s!)
}

export function listSnapshots(dir: string): Snapshot[] {
  if (!dir || !existsSync(dir)) return []
  return readdirSync(dir)
    .map((file) => {
      const takenAt = parseStamp(file)
      if (!takenAt) return null
      const path = join(dir, file)
      return { file, path, takenAt, bytes: statSync(path).size }
    })
    .filter((s): s is Snapshot => s !== null)
    .sort((a, b) => b.takenAt.getTime() - a.takenAt.getTime())
}

/**
 * A snapshot is only trustworthy if it opens and passes integrity_check.
 * A file that exists is not a backup; a file that restores is.
 */
export function verifySnapshot(path: string): string | null {
  let probe: Database.Database | null = null
  try {
    probe = new Database(path, { readonly: true, fileMustExist: true })
    const rows = probe.pragma('integrity_check') as Array<{ integrity_check: string }>
    const first = rows[0]?.integrity_check
    if (first !== 'ok') return `integrity_check: ${first ?? 'no result'}`
    // schema sanity -- a file can pass integrity_check and still be the wrong thing
    probe.prepare('SELECT COUNT(*) c FROM schema_migration').get()
    probe.prepare('SELECT COUNT(*) c FROM member').get()
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  } finally {
    probe?.close()
  }
}

/**
 * Keeps the newest `keepRolling` snapshots, plus the newest snapshot from each
 * of the last `keepMonthly` calendar months. The monthly tier is what saves you
 * from corruption that goes unnoticed for longer than the rolling window.
 */
export function selectForDeletion(snaps: Snapshot[], keepRolling: number, keepMonthly: number): Snapshot[] {
  const keep = new Set<string>()
  snaps.slice(0, Math.max(0, keepRolling)).forEach((s) => keep.add(s.path))

  const monthsSeen = new Set<string>()
  for (const s of snaps) {
    const key = `${s.takenAt.getFullYear()}-${s.takenAt.getMonth()}`
    if (monthsSeen.has(key)) continue
    monthsSeen.add(key)
    if (monthsSeen.size <= Math.max(0, keepMonthly)) keep.add(s.path)
  }
  return snaps.filter((s) => !keep.has(s.path))
}

export interface BackupOptions {
  dir: string
  keepRolling?: number
  keepMonthly?: number
  /** Optional second destination, e.g. a Google Drive or Dropbox sync folder. */
  mirrorDir?: string
}

/**
 * Takes a consistent snapshot using SQLite's online backup API -- not a file
 * copy, which against a live WAL database can produce a file that will not open.
 */
export async function createSnapshot(db: DB, opts: BackupOptions): Promise<SnapshotResult> {
  const { dir, keepRolling = 5, keepMonthly = 12, mirrorDir } = opts
  if (!dir) return { ok: false, error: 'No backup folder configured.', pruned: [] }

  mkdirSync(dir, { recursive: true })
  const name = `${PREFIX}${stamp(new Date())}${SUFFIX}`
  const finalPath = join(dir, name)
  const tmpPath = `${finalPath}.partial`

  try {
    await db.backup(tmpPath)
  } catch (e) {
    rmSync(tmpPath, { force: true })
    return { ok: false, error: `Snapshot failed: ${e instanceof Error ? e.message : String(e)}`, pruned: [] }
  }

  const problem = verifySnapshot(tmpPath)
  if (problem) {
    // Never leave a bad snapshot lying around looking like a good one.
    rmSync(tmpPath, { force: true })
    return { ok: false, error: `Snapshot did not verify, discarded: ${problem}`, pruned: [] }
  }

  renameSync(tmpPath, finalPath)

  if (mirrorDir) {
    try {
      mkdirSync(mirrorDir, { recursive: true })
      copyFileSync(finalPath, join(mirrorDir, name))
    } catch {
      // A failed mirror must not invalidate a good local snapshot.
    }
  }

  const pruned: string[] = []
  for (const doomed of selectForDeletion(listSnapshots(dir), keepRolling, keepMonthly)) {
    try {
      rmSync(doomed.path, { force: true })
      pruned.push(doomed.file)
    } catch {
      /* leave it; a stuck file is not worth failing the backup over */
    }
  }

  return {
    ok: true,
    snapshot: { file: name, path: finalPath, takenAt: new Date(), bytes: statSync(finalPath).size },
    pruned
  }
}
