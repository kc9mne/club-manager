import React, { useEffect, useState } from 'react'
import { Notice } from './ui.tsx'
import type { UpdateState } from '../../shared/types.ts'

/**
 * Says when there is a newer version, and installs it when told to.
 *
 * Shown where she will actually see it rather than behind a menu: the one
 * time this mattered, a fixed bug sat unreached for three weeks and quietly
 * recorded wrong amounts. It still never acts on its own -- a club's books
 * are not something to restart underneath someone mid-entry.
 */
export default function UpdateNotice({ compact = false }: { compact?: boolean }) {
  const [s, setS] = useState<UpdateState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.bfm.updateState().then((v) => { if (alive) setS(v) })
    const off = window.bfm.onUpdateState((v) => { if (alive) setS(v) })
    return () => { alive = false; off() }
  }, [])

  if (!s) return null

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }

  if (s.stage === 'available') {
    return (
      <Notice kind="info" title={`Version ${s.version} is available`}>
        This copy is {s.current}. Nothing is downloaded until you ask.
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn-primary" disabled={busy}
                  onClick={() => void act(() => window.bfm.downloadUpdate())}>
            {busy ? 'Starting...' : 'Download it'}
          </button>
        </div>
      </Notice>
    )
  }

  if (s.stage === 'downloading') {
    return (
      <Notice kind="info" title={`Downloading version ${s.version}`}>
        {s.percent}% of the way there. You can carry on working; it will say when it is ready.
      </Notice>
    )
  }

  if (s.stage === 'ready') {
    return (
      <Notice kind="ok" title={`Version ${s.version} is ready to install`}>
        Club Manager will close and reopen. Everything you have entered is already saved, and a
        copy of the books is put aside before anything changes.
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn-accent" disabled={busy}
                  onClick={() => void window.bfm.installUpdate()}>
            Install now and restart
          </button>
          <span className="muted small">Or leave it &mdash; it will still be here next time.</span>
        </div>
      </Notice>
    )
  }

  if (s.stage === 'error' && !compact) {
    return (
      <Notice kind="warn" title="Could not check for updates">
        {s.message} This does not affect the club&rsquo;s records.
      </Notice>
    )
  }

  return null
}

/** The bit for the Setup screen: always visible, with a button to look now. */
export function UpdatePanel() {
  const [s, setS] = useState<UpdateState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.bfm.updateState().then((v) => { if (alive) setS(v) })
    const off = window.bfm.onUpdateState((v) => { if (alive) setS(v) })
    return () => { alive = false; off() }
  }, [])

  const look = async () => {
    setBusy(true)
    try { setS(await window.bfm.checkForUpdate()) } finally { setBusy(false) }
  }

  const said = (): string => {
    if (!s) return ''
    switch (s.stage) {
      case 'checking': return 'Looking...'
      case 'uptodate': return 'This is the newest version.'
      case 'available': return `Version ${s.version} is available.`
      case 'downloading': return `Downloading version ${s.version} -- ${s.percent}%.`
      case 'ready': return `Version ${s.version} is downloaded and ready to install.`
      case 'unsupported': return s.message ?? ''
      case 'error': return s.message ?? 'Could not check.'
      default: return 'Not checked yet.'
    }
  }

  return (
    <div className="card">
      <h2>Updates</h2>
      <p className="muted small">
        This copy is version {s?.current ?? '--'}. Club Manager looks for a newer one when it
        starts and every few hours, and tells you &mdash; it never downloads or installs anything
        on its own.
      </p>

      <UpdateNotice />

      <div className="row">
        <button disabled={busy || s?.stage === 'unsupported'} onClick={() => void look()}>
          {busy ? 'Looking...' : 'Check for updates now'}
        </button>
        <span className="muted small">{said()}</span>
      </div>
    </div>
  )
}
