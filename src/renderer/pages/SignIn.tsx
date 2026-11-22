import React, { useEffect, useRef, useState } from 'react'
import { api, setSession, type Role, type SignedIn } from '../api.ts'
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
            {needsFirstUser ? 'Set up the first sign-in' : 'Who is using the app?'}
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
            </>
          )}
        </div>
      </div>
    </div>
  )
}
