import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openDatabase, setAuditActor, type DB } from './db/connection.ts'
import { applyMigrations, pendingMigrations } from './db/migrate.ts'
import { MIGRATIONS } from './db/migrations/index.ts'
import { installAuditTriggers } from './db/audit.ts'
import { startServer, type ServerHandle } from './server.ts'
import { initUpdater, stopUpdater, check as checkUpdate, download as downloadUpdate,
  installNow, updateState } from './updater.ts'
import { ensureRecoveryCode } from './auth.ts'
import { writeRecoveryFile } from './recoveryFile.ts'
import { createSnapshot } from './backup.ts'
import * as repo from './repo.ts'
import { readWorkbook, type RawSheet } from './importFinancials.ts'

let db: DB | null = null
let api: ServerHandle | null = null
let win: BrowserWindow | null = null
let backupTimer: NodeJS.Timeout | null = null

const TOKEN = randomBytes(24).toString('hex')

/**
 * `--data <folder>`, or `--data=<folder>`.
 *
 * This is how one installation keeps several clubs apart. Installing the app
 * twice does not: the records live in a per-user AppData folder worked out
 * from the application's name, not from where the program was installed, so a
 * second copy in a second folder would open the first club's books and quietly
 * mix two clubs' accounts into one ledger.
 */
export function dataFromArgv(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--data' && argv[i + 1]) return argv[i + 1] as string
    if (a.startsWith('--data=')) return a.slice('--data='.length)
  }
  return null
}

/**
 * Where the club's records live.
 *
 *  1. --data on the command line -- one shortcut per club.
 *  2. CLUB_MANAGER_DATA, if set -- used for tests and throwaway copies.
 *  3. A `club-data` folder sitting next to the executable -- portable mode. The
 *     whole app plus its records is then one folder you can copy to a USB stick
 *     or hand to another officer, with nothing left behind in AppData.
 *  4. Otherwise the normal per-user AppData location.
 *
 * Only checked for a packaged build: in development `process.execPath` is the
 * Electron binary inside node_modules, which is not where data belongs.
 */
function resolveDataHome(): string | null {
  const fromArgv = dataFromArgv(process.argv)
  if (fromArgv) {
    mkdirSync(fromArgv, { recursive: true })
    return fromArgv
  }
  const fromEnv = process.env['CLUB_MANAGER_DATA']
  if (fromEnv) return fromEnv
  if (app.isPackaged) {
    const beside = join(dirname(process.execPath), 'club-data')
    if (existsSync(beside)) return beside
  }
  return null
}

const dataHome = resolveDataHome()
if (dataHome) app.setPath('userData', dataHome)

const dbPath = (): string => join(app.getPath('userData'), 'data', 'clubmanager.db')
const brandingDir = (): string => join(app.getPath('userData'), 'branding')

/**
 * Two processes writing one SQLite file is the fastest way to lose a club's
 * books, so a second launch just focuses the window that already exists.
 *
 * The lock is held against the records folder, which is set just above, so
 * this stops a second window on the *same* club while leaving two clubs free
 * to be open side by side.
 */
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
}

/**
 * A copy of the books put aside before the schema is touched.
 *
 * Migrations are additive and run in a transaction, so this is belt and
 * braces -- but an update can now arrive without anybody choosing the moment,
 * and "we can go back to five minutes ago" is worth more than the disk space.
 * Kept separate from the ordinary backups so a run of them cannot age it out.
 */
function copyAsideBeforeMigrating(handle: DB, pending: number[]): void {
  const dir = join(app.getPath('userData'), 'before-update')
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const target = join(dir, `clubmanager-before-${pending[0]}-${stamp}.db`)
  handle.prepare('VACUUM INTO ?').run(target)
  console.log(`[migrate] copy put aside at ${target} before ${pending.join(', ')}`)

  // Three is enough to get back past a bad release without filling the disk.
  const old = readdirSync(dir).filter((f) => f.endsWith('.db')).sort()
  for (const f of old.slice(0, Math.max(0, old.length - 3))) {
    try { rmSync(join(dir, f), { force: true }) } catch { /* not worth failing over */ }
  }
}

function openAndPrepare(): DB {
  const handle = openDatabase(dbPath())

  const pending = pendingMigrations(handle, MIGRATIONS)
  if (pending.length > 0) {
    try {
      copyAsideBeforeMigrating(handle, pending)
    } catch (e) {
      // A full disk or a locked folder must not stop the club opening its books.
      console.error('[migrate] could not put a copy aside:', e)
    }
  }

  applyMigrations(handle, MIGRATIONS)
  installAuditTriggers(handle)
  setAuditActor(handle, repo.getSettings(handle)['operator_name'] ?? 'Club Officer')

  // On the very first run -- and on the first run after updating from a version
  // that had no recovery code -- put one on disk beside the records. Without it
  // a sole treasurer who forgets their PIN has no way back into the books.
  const fresh = ensureRecoveryCode(handle)
  if (fresh) {
    try {
      console.log('[recovery] code written to ' + writeRecoveryFile(app.getPath('userData'), fresh))
    } catch (e) {
      // A read-only records folder must not stop the club opening its books.
      console.error('[recovery] could not write the code file:', e)
    }
  }
  return handle
}

async function snapshotIfConfigured(reason: string): Promise<void> {
  if (!db) return
  const s = repo.getSettings(db)
  if (!s['backup_dir']) return
  const res = await createSnapshot(db, {
    dir: s['backup_dir'],
    mirrorDir: s['backup_mirror_dir'] || undefined,
    keepRolling: Number(s['backup_keep_rolling'] ?? 5),
    keepMonthly: Number(s['backup_keep_monthly'] ?? 12)
  })
  if (res.ok) {
    repo.setSettings(db, { last_backup_at: new Date().toISOString() })
    console.log(`[backup] ${reason}: ${res.snapshot?.file}`)
  } else {
    console.error(`[backup] ${reason} failed: ${res.error}`)
  }
}

/**
 * Electron's stock menu offers Toggle DevTools and a pile of entries that mean
 * nothing to a club treasurer. This keeps the editing accelerators people
 * expect, keeps Reload for when someone needs talking through a problem on the
 * phone, and drops the rest.
 */
function buildMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [{ role: 'quit', label: 'Exit Club Manager' }]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', label: 'Refresh the screen' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Normal text size' },
        { role: 'zoomIn', label: 'Bigger text' },
        { role: 'zoomOut', label: 'Smaller text' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for updates',
          // Says what it found. A menu item that starts something invisible
          // and reports nothing reads as a broken menu item, which is how
          // this one was first described.
          click: () => {
            void (async () => {
              const before = updateState()
              if (before.stage === 'unsupported') {
                await dialog.showMessageBox(win!, {
                  type: 'info', title: 'Updates',
                  message: 'Updates only work in an installed copy.',
                  detail: before.message ?? ''
                })
                return
              }
              const s = await checkUpdate()
              const say = s.stage === 'available' || s.stage === 'ready'
                ? {
                    type: 'info' as const,
                    message: `Version ${s.version} is available.`,
                    detail: 'This copy is ' + s.current + '. Close this and you will '
                      + 'see it offered at the top of the window, with a button to '
                      + 'download it. Nothing installs until you say so.'
                  }
                : s.stage === 'downloading'
                  ? { type: 'info' as const,
                      message: `Downloading version ${s.version}.`,
                      detail: `${s.percent}% done.` }
                  : s.stage === 'error'
                    ? { type: 'warning' as const,
                        message: 'Could not check for updates.',
                        detail: (s.message ?? '') + ' This does not affect the club records.' }
                    : { type: 'info' as const,
                        message: 'This is the newest version.',
                        detail: `Club Manager ${s.current}.` }
              await dialog.showMessageBox(win!, { title: 'Updates', ...say })
            })()
          }
        },
        {
          label: 'Where the club records are kept',
          click: () => { void shell.openPath(app.getPath('userData')) }
        },
        {
          label: `About Club Manager`,
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: 'About Club Manager',
              message: `Club Manager ${app.getVersion()}`,
              detail: 'Membership, dues and bookkeeping for a small club.'
                + '\n\nRecords are kept in:\n' + app.getPath('userData')
            })
          }
        }
      ]
    }
  ]))
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Club Manager',
    icon: join(__dirname, '../../assets/brand/app.ico'),
    // White, not the app's paper colour: printToPDF composites the window
    // background into the file, and a tinted page wastes ink on a real
    // printer. The cream the app actually shows comes from CSS on body.
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => { win = null })

  // Looks for a newer release and reports what it found. Nothing downloads or
  // installs until she asks for it.
  initUpdater(win)

  // External links open in the real browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(async () => {
  db = openAndPrepare()
  api = await startServer(db, TOKEN, 0, {
    brandingDir: brandingDir(),
    dataDir: app.getPath('userData')
  })
  console.log(`[api] http://127.0.0.1:${api.port}`)

  ipcMain.handle('bfm:config', () => ({
    apiBase: `http://127.0.0.1:${api?.port}/api`,
    token: TOKEN,
    dataDir: app.getPath('userData'),
    portable: dataHome !== null
  }))

  ipcMain.handle('bfm:chooseFolder', async (_e, title: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title,
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })

  ipcMain.handle('bfm:chooseCsv', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a spreadsheet exported as CSV',
      filters: [{ name: 'CSV files', extensions: ['csv', 'txt'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    const { readFileSync } = await import('node:fs')
    return { path: r.filePaths[0], text: readFileSync(r.filePaths[0], 'utf8') }
  })

  /** Copies the club's logo into the data folder so it travels with the records. */
  ipcMain.handle('bfm:chooseLogo', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose the club logo',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0] || !db) return null

    const source = r.filePaths[0]
    if (statSync(source).size > 4 * 1024 * 1024) {
      return { error: 'That image is larger than 4 MB. Please use a smaller one.' }
    }

    const dir = brandingDir()
    mkdirSync(dir, { recursive: true })
    // only ever one logo on disk, so switching does not leave the old one behind
    for (const old of readdirSync(dir)) {
      if (old.startsWith('logo.')) rmSync(join(dir, old), { force: true })
    }
    const ext = (source.match(/\.[a-z0-9]+$/i)?.[0] ?? '.png').toLowerCase()
    const file = `logo${ext}`
    copyFileSync(source, join(dir, file))
    repo.setSettings(db, { club_logo: file })
    return { file }
  })

  ipcMain.handle('bfm:clearLogo', () => {
    const dir = brandingDir()
    if (existsSync(dir)) {
      for (const old of readdirSync(dir)) {
        if (old.startsWith('logo.')) rmSync(join(dir, old), { force: true })
      }
    }
    if (db) repo.setSettings(db, { club_logo: '' })
    return { ok: true }
  })

  /**
   * A real PDF rather than the browser's print dialog. printToPDF renders the
   * page under print media, so the print stylesheet strips the sidebar and
   * buttons and what lands in the file is the report on its own.
   */
  ipcMain.handle('bfm:savePdf', async (_e, opts: {
    suggestedName: string; title?: string; landscape?: boolean
  }) => {
    if (!win) return null
    const chosen = await dialog.showSaveDialog(win, {
      title: 'Save the report as a PDF',
      defaultPath: opts.suggestedName,
      filters: [{ name: 'PDF document', extensions: ['pdf'] }]
    })
    if (chosen.canceled || !chosen.filePath) return null

    const footer = `<div style="width:100%;font-size:8px;color:#666;padding:0 0.5in;
      display:flex;justify-content:space-between;">
      <span>${(opts.title ?? '').replace(/[<>&]/g, '')}</span>
      <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>`

    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      landscape: opts.landscape === true,
      pageSize: 'Letter',
      margins: { top: 0.5, bottom: 0.6, left: 0.5, right: 0.5 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: footer
    })
    writeFileSync(chosen.filePath, pdf)
    return { path: chosen.filePath }
  })

  /**
   * Reads the club's bookkeeping workbook. Only the Income and Expenses
   * registers carry transactions; the monthly statement tabs in the same file
   * are worked out from them, and Club Manager recalculates those itself, so
   * importing them as well would count everything twice.
   */
  ipcMain.handle('bfm:chooseWorkbook', async () => {
    const chosen = await dialog.showOpenDialog(win!, {
      title: 'Choose the club bookkeeping spreadsheet',
      filters: [{ name: 'Excel workbook', extensions: ['xlsx', 'xlsm'] }],
      properties: ['openFile']
    })
    if (chosen.canceled || !chosen.filePaths[0]) return null

    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(chosen.filePaths[0])

    // Formula cells arrive as objects carrying their last calculated result;
    // rich text and hyperlinks arrive as objects too. Flatten them all.
    const flatten = (v: unknown): unknown => {
      if (v === null || v === undefined) return null
      if (v instanceof Date || typeof v === 'number' || typeof v === 'string') return v
      const o = v as Record<string, unknown>
      if ('result' in o) return flatten(o.result)
      if ('text' in o) return o.text
      if ('richText' in o) {
        return (o.richText as Array<{ text: string }>).map((t) => t.text).join('')
      }
      return null
    }

    const sheets: RawSheet[] = []
    wb.eachSheet((ws) => {
      const rows: Array<Array<unknown>> = []
      const last = ws.rowCount
      for (let r = 1; r <= last; r++) {
        const values = ws.getRow(r).values as unknown[]
        // exceljs is 1-based with a leading hole; drop it
        rows.push((Array.isArray(values) ? values.slice(1) : []).map(flatten))
      }
      sheets.push({ name: ws.name, rows })
    })

    const reading = readWorkbook(sheets)
    return { path: chosen.filePaths[0], ...reading }
  })

  /**
   * A desktop shortcut that opens a second club's books.
   *
   * Installing the app again would not do this: the records folder comes from
   * the application's name, not from where it was installed, so two copies
   * share one ledger. One installation and one shortcut per club is both
   * simpler and the only arrangement that actually keeps them apart -- and it
   * means an update has to be installed once rather than once per club.
   */
  ipcMain.handle('bfm:addClubShortcut', async (_e, clubName: string) => {
    const name = clubName.trim()
    if (!name) return { error: 'Give the club a name first.' }

    const chosen = await dialog.showOpenDialog(win!, {
      title: `Choose a folder to keep ${name}'s records in`,
      properties: ['openDirectory', 'createDirectory']
    })
    if (chosen.canceled || !chosen.filePaths[0]) return null
    const folder = chosen.filePaths[0]

    // An existing club's folder would be opened, not overwritten -- but it is
    // almost certainly not what was meant, so say so rather than find out later.
    const inUse = existsSync(join(folder, 'data', 'clubmanager.db'))

    const safe = name.replace(/[\/:*?"<>|]/g, '-')
    const link = join(app.getPath('desktop'), `${safe}.lnk`)
    try {
      shell.writeShortcutLink(link, 'create', {
        target: process.execPath,
        args: `--data "${folder}"`,
        description: `Club Manager -- ${name}`,
        appUserModelId: 'com.clubmanager.app.' + safe.toLowerCase().replace(/\s+/g, '-')
      })
    } catch (e) {
      return { error: `Could not create the shortcut: ${(e as Error).message}` }
    }
    return { link, folder, inUse }
  })

  ipcMain.handle('bfm:updateState', () => updateState())
  ipcMain.handle('bfm:checkForUpdate', () => checkUpdate())
  ipcMain.handle('bfm:downloadUpdate', () => downloadUpdate())
  ipcMain.handle('bfm:installUpdate', () => { installNow() })

  ipcMain.handle('bfm:openPath', (_e, p: string) => shell.openPath(p))
  ipcMain.handle('bfm:revealPath', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('bfm:setOperator', (_e, name: string) => {
    if (db) setAuditActor(db, name)
  })

  buildMenu()
  createWindow()

  // A clubhouse laptop stays open for hours; a snapshot every six is cheap.
  backupTimer = setInterval(() => void snapshotIfConfigured('scheduled'), 6 * 60 * 60 * 1000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// The most valuable snapshot is the one taken right after the last edit of the
// session, so quitting takes one before the database closes.
let shuttingDown = false
app.on('before-quit', (e) => {
  if (shuttingDown) return
  e.preventDefault()
  shuttingDown = true
  stopUpdater()
  if (backupTimer) clearInterval(backupTimer)
  void (async () => {
    try { await snapshotIfConfigured('on quit') } catch { /* never block shutdown */ }
    try { api?.server.close() } catch { /* ignore */ }
    try { db?.close() } catch { /* ignore */ }
    app.quit()
  })()
})
