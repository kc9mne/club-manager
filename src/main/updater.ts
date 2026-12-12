import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import type { UpdateState } from '../shared/types.ts'

export type { UpdateStage, UpdateState } from '../shared/types.ts'

/**
 * Checking GitHub for a newer release, and installing one when she says so.
 *
 * Deliberately not automatic. A club's books are not something to restart
 * underneath someone mid-entry, and a bad release reaching two clubs with
 * nobody having agreed to it is worse than a week on an old version. So this
 * only ever looks, says what it found, and waits to be told.
 *
 * The database is copied aside before any schema change (see index.ts), which
 * is what makes accepting an update a reversible decision.
 */

let state: UpdateState = {
  stage: 'idle',
  version: null,
  percent: 0,
  message: null,
  checkedAt: null,
  current: app.getVersion()
}

let win: BrowserWindow | null = null
let timer: NodeJS.Timeout | null = null
type Updater = typeof import('electron-updater').autoUpdater
let updater: Updater | null = null

const publish = (next: Partial<UpdateState>): void => {
  state = { ...state, ...next }
  if (win && !win.isDestroyed()) win.webContents.send('bfm:update-state', state)
}

export const updateState = (): UpdateState => state

/**
 * A network error should read as "we could not look", not as a stack trace.
 * The one that actually matters is a release feed that is not there yet.
 */
function explain(err: Error): string {
  const text = String(err?.message ?? err)
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ENETUNREACH/i.test(text)) {
    return 'Could not reach GitHub. Check the internet connection and try again.'
  }
  if (/app-update\.yml|ENOENT|not configured|dev-app-update/i.test(text)) {
    return 'This build was made before updates were set up, so there is nowhere '
      + 'to check. The next installer will be able to update itself.'
  }
  if (/404|Cannot find latest\.yml|No published versions|latest\.yml/i.test(text)) {
    return 'There are no published releases to update to yet.'
  }
  return text
}

export function initUpdater(window: BrowserWindow): void {
  win = window

  // In development there is no installed app to replace, and electron-updater
  // throws rather than no-oping; say so plainly instead.
  if (!app.isPackaged) {
    publish({ stage: 'unsupported', message: 'Updates only work in an installed copy.' })
    return
  }

  void (async () => {
    try {
      // electron-updater is CommonJS. Depending on how the main process is
      // bundled, the dynamic import gives either the module or an interop
      // wrapper with everything under .default -- and in development this
      // whole branch is skipped, so a wrong guess here shows up only in a
      // packaged build. Take whichever one actually has it.
      const mod = await import('electron-updater')
      const found = (mod as { autoUpdater?: Updater }).autoUpdater
        ?? (mod as unknown as { default?: { autoUpdater?: Updater } }).default?.autoUpdater
      if (!found) {
        publish({
          stage: 'error',
          message: 'The update component did not load. Reinstalling Club Manager will fix it.'
        })
        return
      }
      updater = found

      // Nothing happens without a click: no silent download, no install on quit.
      updater.autoDownload = false
      updater.autoInstallOnAppQuit = false
      updater.logger = null

      updater.on('checking-for-update', () => publish({ stage: 'checking', message: null }))
      updater.on('update-available', (info) => publish({
        stage: 'available', version: info.version, message: null,
        checkedAt: new Date().toISOString()
      }))
      updater.on('update-not-available', () => publish({
        stage: 'uptodate', version: null, message: null,
        checkedAt: new Date().toISOString()
      }))
      updater.on('download-progress', (p) => publish({
        stage: 'downloading', percent: Math.round(p.percent)
      }))
      updater.on('update-downloaded', (info) => publish({
        stage: 'ready', version: info.version, percent: 100, message: null
      }))
      updater.on('error', (err) => publish({
        stage: 'error', message: explain(err as Error)
      }))

      // Not the instant she opens it -- let the window settle first.
      setTimeout(() => void check(), 8000)
      timer = setInterval(() => void check(), 6 * 60 * 60 * 1000)
    } catch (e) {
      publish({ stage: 'error', message: explain(e as Error) })
    }
  })()
}

export async function check(): Promise<UpdateState> {
  if (!updater) return state
  // Downloading or ready: leave it alone rather than restarting the dance.
  if (state.stage === 'downloading' || state.stage === 'ready') return state
  try {
    await updater.checkForUpdates()
  } catch (e) {
    publish({ stage: 'error', message: explain(e as Error) })
  }
  return state
}

export async function download(): Promise<UpdateState> {
  if (!updater || state.stage !== 'available') return state
  publish({ stage: 'downloading', percent: 0, message: null })
  try {
    await updater.downloadUpdate()
  } catch (e) {
    publish({ stage: 'error', message: explain(e as Error) })
  }
  return state
}

/**
 * Closes the app and runs the installer. Everything is written to SQLite as it
 * is entered, so there is nothing unsaved to lose -- but the caller still asks
 * first, because a window vanishing without warning is its own kind of bug.
 */
export function installNow(): void {
  if (!updater || state.stage !== 'ready') return
  setImmediate(() => updater?.quitAndInstall(false, true))
}

export function stopUpdater(): void {
  if (timer) clearInterval(timer)
  timer = null
  win = null
}
