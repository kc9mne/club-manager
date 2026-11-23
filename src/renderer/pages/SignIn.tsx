import React, { useEffect, useRef, useState } from 'react'
import { api, info, setSession, type Role, type SignedIn } from '../api.ts'
import logo from '../assets/logo-white.png'
import { ErrorBar, Field, Notice, useAsync } from '../components/ui.tsx'

const ROLE_HINT: Record<Role, string> = {
  treasurer: 'Treasurer',
  officer: 'Officer',
  volunteer: 'Volunteer'
}

/**
 * Who is using the app. A PIN here is about attributing work and keeping a
 * volunteer out of the books -- the club is told plainly that it is not
 * protection against someone who has the laptop.
 */
export default function SignIn({ needsFirstUser, onSignedIn }: {
  needsFirstUser: boolean
  onSignedIn: (who: SignedIn) => void
}) {
  const users = useAsync(() => (needsFirstUser ? Promise.resolve([]) : api.signInUsers()), [needsFirstUser])
  const [chosen, setChosen] = useState<number | null>(null)
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [recovering, setRecovering] = useState(false)

  // first-run fields
  const [name, setName] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')

  const pinRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (chosen !== null) pinRef.current?.focus() }, [chosen])

  const submitPin = async () => {
    if (chosen === null) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.signIn(chosen, pin)
      setSession(r.token)
      onSignedIn({ name: r.name, role: r.role, capabilities: r.capabilities })
    } catch (e) {
      setError((e as Error).message)
      setPin('')
      pinRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  const createFirst = async () => {
    setBusy(true)
    setError(null)
    try {
      const { id } = await api.createFirstUser(name.trim(), newPin)
      const r = await api.signIn(id, newPin)
      setSession(r.token)
      onSignedIn({ name: r.name, role: r.role, capabilities: r.capabilities })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pinOk = /^\d{4,8}$/.test(newPin)
  const canCreate = name.trim().length > 0 && pinOk && newPin === confirmPin

  return (
    <div style={{
      background: 'var(--brand-dark)', minHeight: '100vh',
      display: 'grid', placeItems: 'center', padding: 24
    }}>
      <div style={{ width: 420, maxWidth: '100%' }}>
        <div style={{ textAlign: 'center', marginBottom: 22 }}>
          <img src={logo} alt="" style={{ width: 72 }} />
          <div style={{ color: '#fff', fontSize: 21, fontWeight: 700, marginTop: 8 }}>
            {needsFirstUser ? 'Set up the first sign-in'
              : recovering ? 'Getting back in'
              : 'Who is using the app?'}
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <ErrorBar error={error} />

          {needsFirstUser ? (
            <>
              <p className="muted">
                This first person is the treasurer and can do everything, including adding
                everyone else. You can change the name later.
              </p>
              <Field label="Name">
                <input value={name} onChange={(e) => setName(e.target.value)}
                       placeholder="e.g. Jane Novak" autoFocus />
              </Field>
              <div className="field-row">
                <Field label="Choose a PIN" hint="4 to 8 digits.">
                  <input type="password" inputMode="numeric" value={newPin} maxLength={8}
                         onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} />
                </Field>
                <Field label="And again">
                  <input type="password" inputMode="numeric" value={confirmPin} maxLength={8}
                         onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))} />
                </Field>
              </div>
              {newPin.length > 0 && !pinOk && (
                <p className="hint" style={{ color: 'var(--warn)' }}>A PIN is 4 to 8 digits.</p>
              )}
              {confirmPin.length > 0 && newPin !== confirmPin && (
                <p className="hint" style={{ color: 'var(--warn)' }}>Those two do not match.</p>
              )}

              <Notice kind="info" title="What this PIN is for">
                It records who made each change and keeps helpers out of the books. It does not
                encrypt anything -- whoever has this laptop still has the club's records, so keep
                the machine itself somewhere sensible.
              </Notice>

              <button className="btn-primary" disabled={!canCreate || busy}
                      onClick={() => void createFirst()}>
                {busy ? 'Setting up...' : 'Create and sign in'}
              </button>
            </>
          ) : recovering ? (
            <Recover users={users.data ?? []} initial={chosen}
                     onDone={(id) => {
                       setRecovering(false)
                       setChosen(id); setPin(''); setError(null)
                     }}
                     onCancel={() => setRecovering(false)} />
          ) : chosen === null ? (
            <>
              {(users.data ?? []).length === 0 && !users.loading && (
                <p className="muted">Nobody is set up yet.</p>
              )}
              <div style={{ display: 'grid', gap: 8 }}>
                {(users.data ?? []).map((u) => (
                  <button key={u.id} onClick={() => { setChosen(u.id); setPin(''); setError(null) }}
                          style={{ textAlign: 'left', padding: '12px 14px' }}>
                    <strong>{u.name}</strong>
                    <span className="muted small"> &nbsp;{ROLE_HINT[u.role]}</span>
                    {!u.hasPin && <span className="muted small"> &nbsp;- no PIN set</span>}
                  </button>
                ))}
              </div>
              <ForgotLink onClick={() => { setError(null); setRecovering(true) }} />
            </>
          ) : (
            <>
              <p className="muted">
                {users.data?.find((u) => u.id === chosen)?.name} &mdash; enter your PIN.
              </p>
              <Field label="PIN">
                <input ref={pinRef} type="password" inputMode="numeric" maxLength={8}
                       value={pin}
                       onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                       onKeyDown={(e) => { if (e.key === 'Enter' && pin.length >= 4) void submitPin() }}
                       style={{ fontSize: 22, letterSpacing: '0.35em', textAlign: 'center' }} />
              </Field>
              <div className="row">
                <button className="btn-primary" disabled={pin.length < 4 || busy}
                        onClick={() => void submitPin()}>
                  {busy ? 'Checking...' : 'Sign in'}
                </button>
                <button onClick={() => { setChosen(null); setPin(''); setError(null) }}>Back</button>
              </div>
              <ForgotLink onClick={() => { setError(null); setRecovering(true) }} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function ForgotLink({ onClick }: { onClick: () => void }) {
  return (
    <p className="muted small" style={{ marginTop: 14, marginBottom: 0, textAlign: 'center' }}>
      <button className="btn-link" onClick={onClick}>Forgotten your PIN?</button>
    </p>
  )
}

/**
 * The way back in. A treasurer can reset anybody's PIN from the Setup screen,
 * so this is for the case that screen cannot be reached at all -- the only
 * treasurer has forgotten theirs.
 *
 * The code, rather than a button: a helper taking payments at an event is the
 * one person the PIN is meant to stop, and they are at the keyboard. Asking for
 * something kept in the records folder or on paper is the smallest barrier that
 * still means something, without a server or an email address anywhere.
 */
function Recover({ users, initial, onDone, onCancel }: {
  users: Array<{ id: number; name: string; role: Role; hasPin: boolean }>
  initial: number | null
  onDone: (userId: number) => void
  onCancel: () => void
}) {
  const [who, setWho] = useState<number | ''>(initial ?? users[0]?.id ?? '')
  const [code, setCode] = useState('')
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const available = useAsync(() => api.recoveryAvailable(), [])
  const dataDir = info().dataDir

  const pinOk = /^\d{4,8}$/.test(pin)
  const typed = code.replace(/[^A-Za-z0-9]/g, '').length
  const canSubmit = who !== '' && typed === 16 && pinOk && pin === again && !busy

  const submit = async () => {
    if (who === '') return
    setBusy(true); setError(null)
    try {
      const r = await api.recoverPin(who, code, pin)
      setOk(r.name)
    } catch (e) {
      setError((e as Error).message)
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  if (ok !== null) {
    return (
      <>
        <Notice kind="ok" title="That PIN has been changed">
          {ok} can now sign in with the new PIN. The change is in the activity log, recorded
          against the recovery code rather than a person, so it can always be traced.
        </Notice>
        <button className="btn-primary" onClick={() => onDone(who === '' ? 0 : who)}>
          Sign in
        </button>
      </>
    )
  }

  return (
    <>
      <ErrorBar error={error} />

      {available.data && !available.data.exists ? (
        <Notice kind="bad" title="This club has no recovery code">
          It is made on first run, and this database is older than that. Sign in as a treasurer
          once and Setup will make one.
        </Notice>
      ) : (
        <>
          <p className="muted">
            A treasurer can reset anyone's PIN from the Setup screen, so use that if someone
            can still sign in. This is for when nobody can.
          </p>

          <Notice kind="info" title="Where the code is">
            A file called <span className="mono">recovery code.txt</span> in the club's records
            folder, or the printed copy kept with the club's papers.
            {dataDir && (
              <>
                {' '}
                <button className="btn-link" onClick={() => void window.bfm.revealPath(dataDir)}>
                  Open that folder
                </button>
              </>
            )}
          </Notice>

          <Field label="Whose PIN is being reset?">
            <select value={who} onChange={(e) => setWho(Number(e.target.value))}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name} - {ROLE_HINT[u.role]}</option>
              ))}
            </select>
          </Field>

          <Field label="Recovery code" hint="Dashes, spaces and capitals do not matter.">
            <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus
                   placeholder="XXXX-XXXX-XXXX-XXXX" spellCheck={false}
                   style={{ fontFamily: 'Consolas, "Cascadia Mono", monospace',
                            letterSpacing: '0.08em', fontSize: 17 }} />
          </Field>

          <div className="field-row">
            <Field label="New PIN" hint="4 to 8 digits.">
              <input type="password" inputMode="numeric" maxLength={8} value={pin}
                     onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Field label="And again">
              <input type="password" inputMode="numeric" maxLength={8} value={again}
                     onChange={(e) => setAgain(e.target.value.replace(/\D/g, ''))} />
            </Field>
          </div>
          {again.length > 0 && pin !== again && (
            <p className="hint" style={{ color: 'var(--warn)' }}>Those two do not match.</p>
          )}

          <div className="row">
            <button className="btn-primary" disabled={!canSubmit} onClick={() => void submit()}>
              {busy ? 'Checking...' : 'Set the new PIN'}
            </button>
            <button onClick={onCancel}>Back</button>
          </div>

          <p className="muted small" style={{ marginBottom: 0 }}>
            Five wrong codes and this waits a quarter of an hour.
          </p>
        </>
      )}
    </>
  )
}
