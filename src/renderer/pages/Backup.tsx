import React, { useState } from 'react'
import { api } from '../api.ts'
import { ErrorBar, Field, Notice, fmtBytes, fmtDateTime, useAsync } from '../components/ui.tsx'

export default function Backup({ settings, onSettingsChanged }: {
  settings: Record<string, string>
  onSettingsChanged: () => void
}) {
  const snapshots = useAsync(() => api.backupList(), [])
  const [busy, setBusy] = useState<'run' | 'verify' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)

  const backupDir = settings['backup_dir'] ?? ''
  const mirrorDir = settings['backup_mirror_dir'] ?? ''

  const pick = async (which: 'backup_dir' | 'backup_mirror_dir') => {
    const dir = await window.bfm.chooseFolder(
      which === 'backup_dir' ? 'Choose a folder on this computer for backups'
                             : 'Choose your Google Drive or Dropbox folder')
    if (!dir) return
    await api.saveSettings({ [which]: dir })
    onSettingsChanged()
    snapshots.reload()
  }

  const run = async () => {
    setBusy('run')
    setError(null)
    setMessage(null)
    try {
      const res = await api.backupRun()
      if (res.ok) {
        setMessage({ kind: 'ok', text: `Backup taken and verified: ${res.snapshot?.file}` })
        onSettingsChanged()
      } else {
        setMessage({ kind: 'bad', text: res.error ?? 'The backup did not complete.' })
      }
      snapshots.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const verify = async () => {
    setBusy('verify')
    setError(null)
    setMessage(null)
    try {
      const res = await api.backupVerify()
      setMessage(res.ok
        ? { kind: 'ok', text: `${res.file} opened cleanly and contains the club records.` }
        : { kind: 'bad', text: `${res.file} could not be restored: ${res.error}` })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const list = snapshots.data ?? []

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Backups</h1>
          <p className="lede">
            A complete copy of the club records, taken every few hours, when you close the app, and
            whenever you ask. Each copy is opened and checked before it counts.
          </p>
        </div>
        <button className="btn-primary" disabled={!backupDir || busy !== null} onClick={() => void run()}>
          {busy === 'run' ? 'Working...' : 'Back up now'}
        </button>
      </div>

      <ErrorBar error={error ?? snapshots.error} />

      {message && (
        <Notice kind={message.kind === 'ok' ? 'ok' : 'bad'}
                title={message.kind === 'ok' ? 'All good' : 'Problem'}>
          {message.text}
        </Notice>
      )}

      {!backupDir && (
        <Notice kind="bad" title="No backup folder is set">
          Until you choose a folder, nothing is being backed up.
        </Notice>
      )}

      <div className="card">
        <h2>Where copies are kept</h2>
        <Field label="On this computer">
          <div className="row">
            <input readOnly value={backupDir} placeholder="No folder chosen" style={{ flex: 1 }} />
            <button onClick={() => void pick('backup_dir')}>Choose...</button>
            {backupDir && (
              <button onClick={() => void window.bfm.revealPath(backupDir)}>Open folder</button>
            )}
          </div>
        </Field>

        <Field label="Second copy (Google Drive or Dropbox folder)"
               hint="Each backup is copied here as well. Their desktop app carries it off this computer.">
          <div className="row">
            <input readOnly value={mirrorDir} placeholder="No second copy" style={{ flex: 1 }} />
            <button onClick={() => void pick('backup_mirror_dir')}>Choose...</button>
          </div>
        </Field>

        <Notice kind="info" title="The live records are never synced">
          Only these finished copies go into a synced folder. Putting the working database in
          Dropbox or Drive is how clubs corrupt their books -- the sync client and the app fight
          over the same file.
        </Notice>
      </div>

      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Copies kept ({list.length})</h2>
          <div className="spacer" />
          <button disabled={list.length === 0 || busy !== null} onClick={() => void verify()}>
            {busy === 'verify' ? 'Checking...' : 'Test the newest backup'}
          </button>
        </div>

        <p className="muted small">
          Keeping the last {settings['backup_keep_rolling'] ?? 5}, plus one from each of the last{' '}
          {settings['backup_keep_monthly'] ?? 12} months. Older copies are removed automatically.
        </p>

        {list.length === 0 ? (
          <p className="muted">No backups yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Taken</th>
                  <th>File</th>
                  <th className="num">Size</th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.file}>
                    <td className="nowrap">{fmtDateTime(s.takenAt)}</td>
                    <td className="mono">{s.file}</td>
                    <td className="num">{fmtBytes(s.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>If you ever need to restore</h2>
        <p className="muted">
          Close Club Manager. Copy the backup file you want out of the backup folder, rename it to{' '}
          <span className="mono">clubmanager.db</span>, and put it in the app's data folder, replacing
          the file there. Start Club Manager again.
        </p>
        <Notice kind="warn" title="Try the test button first">
          "Test the newest backup" actually opens the most recent copy and reads the club records
          out of it. A backup nobody has ever opened is not a backup.
        </Notice>
      </div>
    </>
  )
}
