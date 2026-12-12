import { contextBridge, ipcRenderer } from 'electron'
import type { UpdateState } from '../shared/types.ts'

/**
 * The renderer gets no filesystem and no database -- only the address of the
 * local API and the few native dialogs that have to come from the main process.
 */
const bridge = {
  config: (): Promise<{ apiBase: string; token: string; dataDir: string; portable: boolean }> =>
    ipcRenderer.invoke('bfm:config'),
  chooseFolder: (title: string): Promise<string | null> => ipcRenderer.invoke('bfm:chooseFolder', title),
  chooseCsv: (): Promise<{ path: string; text: string } | null> => ipcRenderer.invoke('bfm:chooseCsv'),
  chooseLogo: (): Promise<{ file?: string; error?: string } | null> => ipcRenderer.invoke('bfm:chooseLogo'),
  clearLogo: (): Promise<{ ok: true }> => ipcRenderer.invoke('bfm:clearLogo'),
  savePdf: (opts: { suggestedName: string; title?: string; landscape?: boolean }):
    Promise<{ path: string } | null> => ipcRenderer.invoke('bfm:savePdf', opts),
  chooseWorkbook: (): Promise<unknown | null> => ipcRenderer.invoke('bfm:chooseWorkbook'),
  addClubShortcut: (clubName: string):
    Promise<{ link: string; folder: string; inUse: boolean } | { error: string } | null> =>
    ipcRenderer.invoke('bfm:addClubShortcut', clubName),
  // --- updates
  updateState: (): Promise<UpdateState> => ipcRenderer.invoke('bfm:updateState'),
  checkForUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('bfm:checkForUpdate'),
  downloadUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('bfm:downloadUpdate'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('bfm:installUpdate'),
  /** Main pushes every change here; returns an unsubscribe. */
  onUpdateState: (fn: (s: UpdateState) => void): (() => void) => {
    const handler = (_e: unknown, s: UpdateState): void => fn(s)
    ipcRenderer.on('bfm:update-state', handler)
    return () => { ipcRenderer.off('bfm:update-state', handler) }
  },

  openPath: (path: string): Promise<void> => ipcRenderer.invoke('bfm:openPath', path),
  revealPath: (path: string): Promise<void> => ipcRenderer.invoke('bfm:revealPath', path),
  setOperator: (name: string): Promise<void> => ipcRenderer.invoke('bfm:setOperator', name)
}

contextBridge.exposeInMainWorld('bfm', bridge)

export type BfmBridge = typeof bridge
