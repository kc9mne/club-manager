import React, { useState } from 'react'
import { api } from '../api.ts'
import logo from '../assets/logo-white.png'
import { ErrorBar, Field, MoneyInput, Notice, useAsync } from '../components/ui.tsx'
import type { MembershipType } from '../../shared/types'

const STEPS = ['The club', 'Membership types and dues', 'Where backups go'] as const

export default function SetupWizard({ settings, onDone }: {
  settings: Record<string, string>
  onDone: () => void
}) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [clubName, setClubName] = useState(settings['club_name'] ?? '')
  // Deliberately NOT pre-filled from the seeded placeholder: every change is
  // stamped with this name, and "Club Officer" on all of them tells nobody anything.
  const seededOperator = settings['operator_name'] ?? ''
  const [operator, setOperator] = useState(seededOperator === 'Club Officer' ? '' : seededOperator)
  const [termYear, setTermYear] = useState(settings['current_term_year'] ?? String(new Date().getFullYear()))
  const [backupDir, setBackupDir] = useState(settings['backup_dir'] ?? '')
  const [mirrorDir, setMirrorDir] = useState(settings['backup_mirror_dir'] ?? '')

  const types = useAsync(() => api.membershipTypes(true), [])
  const [dues, setDues] = useState<Record<number, number>>({})
  const [hours, setHours] = useState<Record<number, number>>({})

  const duesFor = (t: MembershipType): number => dues[t.id] ?? t.annual_dues_cents
  const hoursFor = (t: MembershipType): number => hours[t.id] ?? t.required_work_hours

  const pickFolder = async (which: 'local' | 'mirror') => {
    const dir = await window.bfm.chooseFolder(
      which === 'local' ? 'Choose a folder on this computer for backups'
                        : 'Choose your Google Drive or Dropbox folder')
    if (!dir) return
    if (which === 'local') setBackupDir(dir); else setMirrorDir(dir)
  }

  const finish = async () => {
    setBusy(true)
    setError(null)
    try {
      for (const t of types.data ?? []) {
        const d = duesFor(t)
        const h = hoursFor(t)
        if (d !== t.annual_dues_cents || h !== t.required_work_hours) {
          await api.updateMembershipType(t.id, { annual_dues_cents: d, required_work_hours: h })
        }
      }
      await api.saveSettings({
        club_name: clubName,
        operator_name: operator || 'Club Officer',
        current_term_year: termYear,
        backup_dir: backupDir,
        backup_mirror_dir: mirrorDir,
        setup_complete: '1'
      })
      await window.bfm.setOperator(operator || 'Club Officer')
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const canAdvance =
    step === 0 ? clubName.trim().length > 0 && operator.trim().length > 0 && /^\d{4}$/.test(termYear)
    : step === 1 ? (types.data ?? []).some((t) => duesFor(t) > 0)
    : backupDir.trim().length > 0

  return (
    <div style={{ background: 'var(--brand-dark)', minHeight: '100vh', padding: '40px 20px' }}>
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 24 }}>
          <img src={logo} alt="" style={{ width: 76 }} />
          <div>
            <div style={{ color: '#fff', fontSize: 22, fontWeight: 700 }}>Welcome to Club Manager</div>
            <div style={{ color: '#8aa0bb', fontSize: 14 }}>
              Three short steps and you are ready to add members.
            </div>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="steps">
            {STEPS.map((s, i) => (
              <div key={s} className={`step ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`}>
                <span className="dot">{i < step ? '✓' : i + 1}</span>{s}
              </div>
            ))}
          </div>

          <ErrorBar error={error} />

          {step === 0 && (
            <>
              <h2>What should we call the club?</h2>
              <p className="muted">This appears at the top of every screen and on printed pages.</p>
              <Field label="Club name">
                <input value={clubName} onChange={(e) => setClubName(e.target.value)} />
              </Field>
              <Field label="Your name"
                     hint="Every change is recorded against a name, so the club can always see who did what.">
                <input value={operator} onChange={(e) => setOperator(e.target.value)}
                       placeholder="e.g. Jane Smith, Treasurer" />
              </Field>
              <Field label="Membership season"
                     hint="The year dues are being collected for. You can change this later.">
                <input value={termYear} onChange={(e) => setTermYear(e.target.value)} maxLength={4} />
              </Field>
            </>
          )}

          {step === 1 && (
            <>
              <h2>What does a membership cost?</h2>
              <p className="muted">
                Fill in the ones the club actually uses and leave the rest at zero. You can rename,
                add or retire these later under Setup.
              </p>
              <Notice kind="warn" title="These start at $0 on purpose">
                Nothing was guessed for you. A membership left at $0 will show as $0 on renewals.
              </Notice>

              <table>
                <thead>
                  <tr>
                    <th>Membership</th>
                    <th className="num" style={{ width: 130 }}>Annual dues</th>
                    <th className="num" style={{ width: 130 }}>Work hours</th>
                  </tr>
                </thead>
                <tbody>
                  {(types.data ?? []).map((t) => (
                    <tr key={t.id}>
                      <td>
                        <strong>{t.name}</strong>
                        {t.covers_household === 1 && <> <span className="chip chip-mute">whole household</span></>}
                      </td>
                      <td className="num">
                        <MoneyInput cents={duesFor(t)}
                                    onChange={(c) => setDues((p) => ({ ...p, [t.id]: c }))} />
                      </td>
                      <td className="num">
                        <input type="number" min={0} step={0.5} value={hoursFor(t)}
                               onChange={(e) => setHours((p) => ({ ...p, [t.id]: Number(e.target.value) }))} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {step === 2 && (
            <>
              <h2>Where should backups be kept?</h2>
              <p className="muted">
                Club Manager takes a complete, verified copy of the club records every few hours and
                again when you close the app. It keeps the last five, plus one from each of the
                last twelve months.
              </p>

              <Field label="Backup folder on this computer"
                     hint="Somewhere on this machine. Pick a folder that is not inside the app itself.">
                <div className="row">
                  <input readOnly value={backupDir} placeholder="No folder chosen yet"
                         style={{ flex: 1 }} />
                  <button onClick={() => void pickFolder('local')}>Choose...</button>
                </div>
              </Field>

              <Field label="Second copy (optional)"
                     hint="Choose your Google Drive or Dropbox folder and each backup is copied there too.">
                <div className="row">
                  <input readOnly value={mirrorDir} placeholder="No second copy"
                         style={{ flex: 1 }} />
                  <button onClick={() => void pickFolder('mirror')}>Choose...</button>
                  {mirrorDir && <button className="btn-sm" onClick={() => setMirrorDir('')}>Clear</button>}
                </div>
              </Field>

              <Notice kind="info" title="Why a folder and not a login">
                Backups are copied into whichever folder you pick. If that is your Google Drive or
                Dropbox folder, their own app carries the copy off this computer. There is no extra
                password for the club to lose, and the live records are never synced while in use.
              </Notice>
            </>
          )}

          <div className="row" style={{ marginTop: 20 }}>
            {step > 0 && <button onClick={() => setStep(step - 1)}>Back</button>}
            <div className="spacer" />
            {step < 2
              ? <button className="btn-primary" disabled={!canAdvance} onClick={() => setStep(step + 1)}>
                  Continue
                </button>
              : <button className="btn-accent" disabled={!canAdvance || busy} onClick={() => void finish()}>
                  {busy ? 'Saving...' : 'Finish setup'}
                </button>}
          </div>

          {!canAdvance && step === 1 && (
            <div className="hint" style={{ marginTop: 8 }}>
              Set dues on at least one membership type to continue.
            </div>
          )}
          {!canAdvance && step === 2 && (
            <div className="hint" style={{ marginTop: 8 }}>
              Choose a backup folder to continue. This is the one thing you should not skip.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
