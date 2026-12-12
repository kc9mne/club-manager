import type { Migration } from '../migrate'
import init001 from './001_init.sql?raw'
import seed002 from './002_seed.sql?raw'
import ledger003 from './003_ledger.sql?raw'
import coa004 from './004_coa.sql?raw'
import typeAccounts005 from './005_type_accounts.sql?raw'
import fiscal006 from './006_fiscal_year.sql?raw'
import users007 from './007_users.sql?raw'
import recovery008 from './008_recovery.sql?raw'
import fingerprint009 from './009_import_fingerprint.sql?raw'
import fundraising010 from './010_fundraising.sql?raw'
import startup011 from './011_startup_funds.sql?raw'

/** Bundled at build time so the packaged app has no SQL files to locate on disk. */
export const MIGRATIONS: Migration[] = [
  { version: 1, name: '001_init', sql: init001 },
  { version: 2, name: '002_seed', sql: seed002 },
  { version: 3, name: '003_ledger', sql: ledger003 },
  { version: 4, name: '004_coa', sql: coa004 },
  { version: 5, name: '005_type_accounts', sql: typeAccounts005 },
  { version: 6, name: '006_fiscal_year', sql: fiscal006 },
  { version: 7, name: '007_users', sql: users007 },
  { version: 8, name: '008_recovery', sql: recovery008 },
  { version: 9, name: '009_import_fingerprint', sql: fingerprint009 },
  { version: 10, name: '010_fundraising', sql: fundraising010 },
  { version: 11, name: '011_startup_funds', sql: startup011 }
]
