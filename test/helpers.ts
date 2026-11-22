import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Migration } from '../src/main/db/migrate.ts'

const MIG_DIR = resolve(import.meta.dirname, '../src/main/db/migrations')

/**
 * Every migration on disk, in order -- so tests run against the same schema
 * the app builds, rather than a hand-maintained subset that silently drifts.
 */
export const ALL_MIGRATIONS: Migration[] = readdirSync(MIG_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((file, i) => ({
    version: i + 1,
    name: file.replace(/\.sql$/, ''),
    sql: readFileSync(join(MIG_DIR, file), 'utf8')
  }))
