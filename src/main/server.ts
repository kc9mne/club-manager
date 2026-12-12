import express, { type Express, type Request, type Response, type NextFunction } from 'express'
import type { Server } from 'node:http'
import type { DB } from './db/connection.ts'
import { integrityProblem } from './db/connection.ts'
import * as repo from './repo.ts'
import { createSnapshot, listSnapshots, verifySnapshot } from './backup.ts'
import { parseCsv, planMemberImport, applyMemberImport } from './import.ts'
import * as L from './ledger.ts'
import { buildStatement, buildComparison, buildMonthsReport, nonMemberIncome,
  fiscalYearStart, fiscalYearEnd } from './reports.ts'
import { syncDuesPosting } from './postings.ts'
import * as fin from './importFinancials.ts'
import * as auth from './auth.ts'
import { setAuditActor } from './db/connection.ts'
import { writeRecoveryFile } from './recoveryFile.ts'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'

export interface ServerHandle {
  server: Server
  port: number
  token: string
}

const int = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'string' ? parseInt(v, 10) : Number(v)
  return Number.isFinite(n) ? n : fallback
}

/**
 * The UI never touches SQLite directly -- it talks to this. Phase 1 binds to
 * loopback only; Phase 2 opens it to the LAN for event check-in, which is why
 * the boundary exists now rather than being retrofitted later.
 */
export interface AppOptions {
  /** Where an uploaded club logo is stored; served back as a data URL. */
  brandingDir?: string
  /** The club's records folder -- where the recovery code file is kept. */
  dataDir?: string
}

export function buildApp(db: DB, token: string, opts: AppOptions = {}): Express {
  const app = express()
  app.use(express.json({ limit: '25mb' }))
  app.use(express.text({ type: 'text/csv', limit: '25mb' }))

  // Loopback-only is not by itself authentication: any process or stray browser
  // tab on this machine could reach it. The token keeps it to our own window.
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.get('x-bfm-token') !== token) {
      res.status(401).json({ error: 'Unauthorized' })
      return
    }
    next()
  })

  const ok = (res: Response, body: unknown): void => { res.json(body) }

  /**
   * A database with nobody in it yet -- a fresh install, or one upgraded from
   * before sign-in existed -- is treated as the treasurer so the club is never
   * locked out of its own records. The UI's first job is then to create a real
   * treasurer. Once anyone exists this stops applying, and deleteUser() refuses
   * to remove the last treasurer, so it cannot be reached again from the UI.
   */
  const effectiveSession = (req: Request): auth.Session | null => {
    const found = auth.sessionFor(req.get('x-bfm-session') ?? undefined)
    if (found) return found
    if (auth.userCount(db) === 0) {
      return {
        token: 'bootstrap', userId: 0, name: 'Club Officer', role: 'treasurer',
        capabilities: auth.capabilitiesOf('treasurer')
      }
    }
    return null
  }

  const requires = (capability: auth.Capability) =>
    (req: Request, res: Response, next: NextFunction): void => {
      const session = effectiveSession(req)
      if (!session) { res.status(401).json({ error: 'Please sign in first.' }); return }
      if (!session.capabilities.includes(capability)) {
        res.status(403).json({
          error: `Your sign-in does not allow that. Ask a treasurer.`
        })
        return
      }
      // So the audit trail names the person, not a setting.
      setAuditActor(db, session.name)
      next()
    }

  const signedIn = (req: Request, res: Response, next: NextFunction): void => {
    const session = effectiveSession(req)
    if (!session) { res.status(401).json({ error: 'Please sign in first.' }); return }
    setAuditActor(db, session.name)
    next()
  }

  // -------------------------------------------------------------------- auth
  app.get('/api/auth/state', (req, res) => {
    const session = auth.sessionFor(req.get('x-bfm-session') ?? undefined)
    ok(res, {
      needsFirstUser: auth.userCount(db) === 0,
      signedIn: session
        ? { name: session.name, role: session.role, capabilities: session.capabilities }
        : null
    })
  })

  /** Names and roles only -- enough to draw the picker, nothing more. */
  app.get('/api/auth/users', (_req, res) => ok(res, auth.listUsers(db).map((u) => ({
    id: u.id, name: u.name, role: u.role, hasPin: u.hasPin
  }))))

  app.post('/api/auth/signin', (req, res) => {
    try {
      const session = auth.signIn(db, int(req.body?.user_id), String(req.body?.pin ?? ''))
      ok(res, {
        token: session.token, name: session.name,
        role: session.role, capabilities: session.capabilities
      })
    } catch (e) {
      res.status(401).json({ error: e instanceof Error ? e.message : 'Could not sign in.' })
    }
  })

  app.post('/api/auth/signout', (req, res) => {
    const token = req.get('x-bfm-session')
    if (token) auth.signOut(token)
    ok(res, { ok: true })
  })

  /** Only ever works on a database with nobody in it. */
  app.post('/api/auth/first-user', (req, res) => {
    if (auth.userCount(db) > 0) {
      res.status(409).json({ error: 'This club already has people set up.' })
      return
    }
    const id = auth.createUser(db, String(req.body?.name ?? ''), 'treasurer', String(req.body?.pin ?? ''))
    ok(res, { id })
  })

  // ------------------------------------------------------- forgotten PIN
  /**
   * Readable without signing in, by necessity: it is what the sign-in screen
   * asks before offering a way back in. It says only whether a code exists and
   * whether recovery is locked out -- never anything derived from the code.
   */
  app.get('/api/auth/recovery', (_req, res) => {
    const state = auth.recoveryState(db)
    ok(res, { exists: state.exists, lockedUntil: state.lockedUntil })
  })

  /**
   * Sets a new PIN on proof of the recovery code. No session comes back: the
   * new PIN still has to be typed on the sign-in screen, so a code read over
   * the phone does not by itself put anyone inside the books.
   */
  app.post('/api/auth/recover', (req, res) => {
    try {
      // Named plainly in the audit trail -- a PIN reset that bypassed the
      // treasurer is exactly the entry someone should be able to find later.
      setAuditActor(db, 'recovery code')
      const { name } = auth.redeemRecoveryCode(
        db, int(req.body?.user_id), String(req.body?.code ?? ''), String(req.body?.pin ?? ''))
      ok(res, { name })
    } catch (e) {
      res.status(401).json({ error: e instanceof Error ? e.message : 'Could not reset that PIN.' })
    }
  })

  /** Replaces the code and rewrites the file. Shown once; never readable again. */
  app.post('/api/recovery/new', requires('admin'), (_req, res) => {
    const code = auth.regenerateRecoveryCode(db)
    const path = opts.dataDir ? writeRecoveryFile(opts.dataDir, code) : null
    ok(res, { code, path })
  })

  app.get('/api/recovery', requires('admin'), (_req, res) => ok(res, auth.recoveryState(db)))

  // ------------------------------------------------------------ user admin
  app.get('/api/users', requires('admin'), (req, res) =>
    ok(res, auth.listUsers(db, req.query.all === '1')))
  app.post('/api/users', requires('admin'), (req, res) => ok(res, {
    id: auth.createUser(db, String(req.body?.name ?? ''), req.body?.role as auth.Role,
                        req.body?.pin ? String(req.body.pin) : undefined)
  }))
  app.put('/api/users/:id', requires('admin'), (req, res) => {
    auth.updateUser(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })
  app.post('/api/users/:id/pin', requires('admin'), (req, res) => {
    auth.setPin(db, int(req.params.id), String(req.body?.pin ?? ''))
    ok(res, { ok: true })
  })
  app.delete('/api/users/:id', requires('admin'), (req, res) => {
    auth.deleteUser(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // ------------------------------------------------------------------ health
  app.get('/api/health', (_req, res) => {
    ok(res, {
      status: 'ok',
      schemaVersion: (db.prepare('SELECT COALESCE(MAX(version),0) v FROM schema_migration')
        .get() as { v: number }).v,
      integrity: integrityProblem(db) ?? 'ok'
    })
  })

  // ---------------------------------------------------------------- settings
  app.get('/api/settings', (_req, res) => ok(res, repo.getSettings(db)))
  app.put('/api/settings', (req, res) => {
    repo.setSettings(db, req.body as Record<string, string>)
    ok(res, repo.getSettings(db))
  })

  // -------------------------------------------------------- membership types
  app.get('/api/membership-types', (req, res) =>
    ok(res, repo.listMembershipTypes(db, req.query.all === '1')))
  app.post('/api/membership-types', (req, res) =>
    ok(res, { id: repo.createMembershipType(db, req.body) }))
  app.put('/api/membership-types/:id', (req, res) => {
    repo.updateMembershipType(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })

  // -------------------------------------------------------------- households
  app.get('/api/households', (_req, res) => ok(res, repo.listHouseholds(db)))
  app.get('/api/households/:id', (req, res) => {
    const h = repo.getHousehold(db, int(req.params.id))
    if (!h) { res.status(404).json({ error: 'Not found' }); return }
    ok(res, h)
  })
  app.post('/api/households', (req, res) => ok(res, { id: repo.createHousehold(db, req.body) }))
  app.put('/api/households/:id', (req, res) => {
    repo.updateHousehold(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })
  app.delete('/api/households/:id', (req, res) => {
    repo.deleteHousehold(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // ----------------------------------------------------------------- members
  app.get('/api/members', (req, res) => ok(res, repo.listMembers(db, {
    termYear: int(req.query.year, repo.currentTermYear(db)),
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
    status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined
  })))
  app.get('/api/members/:id', (req, res) => {
    const m = repo.getMember(db, int(req.params.id))
    if (!m) { res.status(404).json({ error: 'Not found' }); return }
    ok(res, m)
  })
  app.post('/api/members', (req, res) => ok(res, { id: repo.createMember(db, req.body) }))
  app.put('/api/members/:id', (req, res) => {
    repo.updateMember(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })
  app.delete('/api/members/:id', (req, res) => {
    repo.deleteMember(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // ------------------------------------------------------------- memberships
  app.get('/api/memberships', (req, res) =>
    ok(res, repo.listMemberships(db, int(req.query.year, repo.currentTermYear(db)))))
  app.get('/api/memberships/:householdId', (req, res) =>
    ok(res, repo.getMembership(db, int(req.params.householdId),
      int(req.query.year, repo.currentTermYear(db))) ?? null))
  app.post('/api/memberships', (req, res) => {
    const id = repo.upsertMembership(db, req.body)
    const posting = syncDuesPosting(db, id)
    ok(res, { id, posting })
  })
  app.delete('/api/memberships/:id', (req, res) => {
    const id = int(req.params.id)
    repo.voidMembership(db, id)
    syncDuesPosting(db, id)   // pulls the matching journal entry with it
    ok(res, { ok: true })
  })

  // -------------------------------------------------------------- work hours
  app.get('/api/work-hours', (req, res) => ok(res, repo.listWorkHours(
    db, int(req.query.member_id), int(req.query.year, repo.currentTermYear(db)))))
  app.post('/api/work-hours', (req, res) => ok(res, { id: repo.createWorkHours(db, req.body) }))
  app.delete('/api/work-hours/:id', (req, res) => {
    repo.deleteWorkHours(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // ------------------------------------------------------------------- audit
  app.get('/api/audit', (req, res) => ok(res, repo.recentAudit(db, int(req.query.limit, 200))))
  app.get('/api/audit/:table/:id', (req, res) =>
    ok(res, repo.auditForRow(db, String(req.params.table), int(req.params.id))))

  // ------------------------------------------------------------------ backup
  app.get('/api/backup/list', (_req, res) => {
    const dir = repo.getSettings(db)['backup_dir'] ?? ''
    ok(res, listSnapshots(dir).map((s) => ({ ...s, takenAt: s.takenAt.toISOString() })))
  })
  app.post('/api/backup/run', async (_req, res) => {
    const s = repo.getSettings(db)
    const result = await createSnapshot(db, {
      dir: s['backup_dir'] ?? '',
      mirrorDir: s['backup_mirror_dir'] || undefined,
      keepRolling: int(s['backup_keep_rolling'], 5),
      keepMonthly: int(s['backup_keep_monthly'], 12)
    })
    if (result.ok) repo.setSettings(db, { last_backup_at: new Date().toISOString() })
    res.status(result.ok ? 200 : 400).json(result)
  })
  /** Proves the newest snapshot actually opens. An untested backup is not a backup. */
  app.post('/api/backup/verify', (_req, res) => {
    const dir = repo.getSettings(db)['backup_dir'] ?? ''
    const newest = listSnapshots(dir)[0]
    if (!newest) { res.status(400).json({ ok: false, error: 'No snapshots to verify.' }); return }
    const problem = verifySnapshot(newest.path)
    ok(res, { ok: problem === null, file: newest.file, error: problem ?? undefined })
  })

  // ------------------------------------------------------------------ import
  /** Dry run by default: the treasurer sees exactly what will happen first. */
  app.post('/api/import/members/plan', (req, res) => {
    const rows = parseCsv(String(req.body?.csv ?? ''))
    ok(res, planMemberImport(db, rows, req.body?.mapping ?? {}))
  })
  app.post('/api/import/members/apply', (req, res) => {
    const rows = parseCsv(String(req.body?.csv ?? ''))
    const plan = planMemberImport(db, rows, req.body?.mapping ?? {})
    ok(res, applyMemberImport(db, plan))
  })


  // --------------------------------------------------- financial import
  app.post('/api/import/financials/guess', requires('books:write'), (req, res) =>
    ok(res, fin.guessMapping(req.body?.headers ?? [], L.listAccounts(db))))

  app.post('/api/import/financials/plan', requires('books:write'), (req, res) =>
    ok(res, fin.planFinancialImport(db, req.body?.rows ?? [], req.body?.mapping ?? {},
      int(req.body?.bank_account_id))))

  app.post('/api/import/financials/apply', requires('books:write'), (req, res) => {
    const plan = fin.planFinancialImport(db, req.body?.rows ?? [], req.body?.mapping ?? {},
      int(req.body?.bank_account_id))
    ok(res, fin.applyFinancialImport(db, plan))
  })

  // ---------------------------------------------------------------- accounts
  app.get('/api/accounts', (req, res) =>
    ok(res, L.listAccounts(db, { includeInactive: req.query.all === '1' })))
  app.post('/api/accounts', (req, res) => ok(res, { id: L.createAccount(db, req.body) }))
  app.put('/api/accounts/:id', (req, res) => {
    L.updateAccount(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })
  app.delete('/api/accounts/:id', (req, res) => {
    L.deleteAccount(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // ------------------------------------------------------------ transactions
  app.get('/api/entries', (req, res) => ok(res, L.listEntries(db, {
    from: req.query.from as string | undefined,
    to: req.query.to as string | undefined,
    accountId: req.query.account ? int(req.query.account) : undefined,
    limit: req.query.limit ? int(req.query.limit) : undefined
  })))
  app.get('/api/entries/:id', (req, res) => {
    const e = L.getEntry(db, int(req.params.id))
    if (!e) { res.status(404).json({ error: 'Not found' }); return }
    ok(res, e)
  })
  app.post('/api/entries', (req, res) => ok(res, { id: L.postEntry(db, req.body) }))
  app.put('/api/entries/:id', (req, res) => {
    L.updateEntry(db, int(req.params.id), req.body)
    ok(res, { ok: true })
  })
  app.delete('/api/entries/:id', (req, res) => {
    L.voidEntry(db, int(req.params.id))
    ok(res, { ok: true })
  })

  // -------------------------------------------------------- opening balances
  app.get('/api/opening-balances', (_req, res) => ok(res, L.getOpeningBalances(db)))
  app.post('/api/opening-balances', (req, res) => {
    const id = L.setOpeningBalances(db, String(req.body?.as_of ?? ''), req.body?.balances ?? [])
    ok(res, { entryId: id })
  })

  // ---------------------------------------------------------------- register
  app.get('/api/register/:accountId', (req, res) => ok(res, L.register(db, int(req.params.accountId), {
    from: req.query.from as string | undefined,
    to: req.query.to as string | undefined
  })))
  app.post('/api/register/lines/:lineId/cleared', (req, res) => {
    L.setCleared(db, int(req.params.lineId), (req.body?.cleared_on as string) || null)
    ok(res, { ok: true })
  })

  // ----------------------------------------------------------------- reports
  const fiscalStart = (): number => int(repo.getSettings(db)['fiscal_year_start_month'], 1)

  app.get('/api/reports/statement', (req, res) => {
    const to = (req.query.to as string) || new Date().toISOString().slice(0, 10)
    const from = (req.query.from as string) || `${to.slice(0, 7)}-01`
    // empty=1 keeps accounts that never moved, which the printed statement
    // lists so it can be read line against the club's own paperwork.
    ok(res, buildStatement(db, from, to, fiscalStart(), req.query.empty === '1'))
  })
  /** One account's balance as at today: the drawer asks for the event float. */
  app.get('/api/accounts/:id/balance', requires('reports:read'), (req, res) => {
    const totals = L.accountTotals(db, {})
    const id = int(req.params.id)
    const acc = L.getAccount(db, id)
    const t = totals.get(id)
    ok(res, {
      cents: acc && t ? L.signedBalance(acc.type, t.debit, t.credit) : 0
    })
  })

  app.get('/api/reports/months', (req, res) => {
    const end = (req.query.end as string) || new Date().toISOString().slice(0, 7)
    ok(res, buildMonthsReport(db, end, int(req.query.count, 3)))
  })
  app.get('/api/reports/comparison', (req, res) => {
    const anchor = (req.query.asOf as string) || new Date().toISOString().slice(0, 10)
    ok(res, buildComparison(db, anchor, fiscalStart(), int(req.query.years, 3)))
  })
  app.get('/api/reports/trial-balance', (req, res) =>
    ok(res, L.trialBalance(db, req.query.asOf as string | undefined)))
  /** Scoped to the club's financial year, not the calendar year. */
  app.get('/api/reports/nonmember', (req, res) => {
    const m = fiscalStart()
    const anchor = (req.query.asOf as string) ||
      `${(req.query.year as string) || new Date().getFullYear()}-12-31`
    const start = fiscalYearStart(anchor, m)
    ok(res, { ...nonMemberIncome(db, start, fiscalYearEnd(start)), yearLabel: start.slice(0, 4) })
  })
  /** Should always report clean; if it does not, the statements cannot be trusted. */
  app.get('/api/reports/ledger-health', (_req, res) => {
    const unbalanced = L.unbalancedEntries(db)
    const tb = L.trialBalance(db)
    ok(res, { unbalanced, balanced: tb.balanced, totalDebit: tb.totalDebit, totalCredit: tb.totalCredit })
  })

  // ---------------------------------------------------------------- branding
  app.get('/api/branding/logo', (_req, res) => {
    const file = repo.getSettings(db)['club_logo']
    if (!file || !opts.brandingDir) { ok(res, { dataUrl: null }); return }
    const path = join(opts.brandingDir, file)
    if (!existsSync(path)) { ok(res, { dataUrl: null }); return }
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
                   '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }[
      extname(path).toLowerCase()] ?? 'image/png'
    ok(res, { dataUrl: `data:${mime};base64,${readFileSync(path).toString('base64')}` })
  })

  // Errors become JSON, not an HTML stack trace the renderer cannot parse.
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(400).json({ error: err.message })
  })

  return app
}

export function startServer(
  db: DB, token: string, port = 0, opts: AppOptions = {}
): Promise<ServerHandle> {
  return new Promise((resolve, reject) => {
    const app = buildApp(db, token, opts)
    const server = app.listen(port, '127.0.0.1')
    server.once('listening', () => {
      const addr = server.address()
      const bound = typeof addr === 'object' && addr ? addr.port : port
      resolve({ server, port: bound, token })
    })
    server.once('error', reject)
  })
}
