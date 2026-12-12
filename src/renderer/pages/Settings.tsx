import React, { useState } from 'react'
import { api, info, type Account, type Role } from '../api.ts'
import { Chip, ErrorBar, Field, MoneyInput, Notice, fmtDate, fmtMoney, useAsync } from '../components/ui.tsx'
import { UpdatePanel } from '../components/UpdateNotice.tsx'
import type { MembershipType } from '../../shared/types'

export default function Settings({ settings, onSaved }: {
  settings: Record<string, string>
  onSaved: () => void
}) {
  const [clubName, setClubName] = useState(settings['club_name'] ?? '')
  const [operator, setOperator] = useState(settings['operator_name'] ?? '')
  const [termYear, setTermYear] = useState(settings['current_term_year'] ?? '')
  const [fiscalMonth, setFiscalMonth] = useState(settings['fiscal_year_start_month'] ?? '1')
  const [keepRolling, setKeepRolling] = useState(settings['backup_keep_rolling'] ?? '5')
  const [keepMonthly, setKeepMonthly] = useState(settings['backup_keep_monthly'] ?? '12')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const types = useAsync(() => api.membershipTypes(true), [])
  const health = useAsync(() => api.health(), [])
  const accounts = useAsync(() => api.accounts(true), [])
  const ledgerHealth = useAsync(() => api.ledgerHealth(), [])
  const branding = useAsync(() => api.logo(), [settings['club_logo']])

  const [duesAccount, setDuesAccount] = useState(settings['ledger_dues_income_account'] ?? '')
  const [receiptsAccount, setReceiptsAccount] = useState(settings['ledger_receipts_account'] ?? '')
  const [autopost, setAutopost] = useState(settings['ledger_autopost_dues'] === '1')

  const pickLogo = async () => {
    const r = await window.bfm.chooseLogo()
    if (!r) return
    if (r.error) { setError(r.error); return }
    onSaved()
    branding.reload()
  }

  const dropLogo = async () => {
    await window.bfm.clearLogo()
    onSaved()
    branding.reload()
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.saveSettings({
        club_name: clubName,
        operator_name: operator,
        current_term_year: termYear,
        fiscal_year_start_month: fiscalMonth,
        backup_keep_rolling: keepRolling,
        backup_keep_monthly: keepMonthly,
        ledger_dues_income_account: duesAccount,
        ledger_receipts_account: receiptsAccount,
        ledger_autopost_dues: autopost ? '1' : '0'
      })
      await window.bfm.setOperator(operator)
      setSaved(true)
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Setup</h1>
          <p className="lede">Club details, who is using the app, and what a membership costs.</p>
        </div>
        <button className="btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving...' : 'Save changes'}
        </button>
      </div>

      <ErrorBar error={error} />
      {saved && <Notice kind="ok" title="Saved">Your changes have been recorded.</Notice>}

      <div className="card">
        <h2>The club</h2>
        <div className="field-row">
          <Field label="Club name">
            <input value={clubName} onChange={(e) => { setClubName(e.target.value); setSaved(false) }} />
          </Field>
          <Field label="Current season"
                 hint="Dues, renewals and work hours are tracked against this year.">
            <input value={termYear} maxLength={4}
                   onChange={(e) => { setTermYear(e.target.value); setSaved(false) }} />
          </Field>
        </div>
        <Field label="Your name"
               hint="Shown against every change in the activity log. Change it when someone else takes over.">
          <input value={operator} onChange={(e) => { setOperator(e.target.value); setSaved(false) }} />
        </Field>

        <Field label="Financial year starts in"
               hint="Not every club runs on the calendar. Reports and year-to-date figures follow this.">
          <select value={fiscalMonth}
                  onChange={(e) => { setFiscalMonth(e.target.value); setSaved(false) }}
                  style={{ maxWidth: 260 }}>
            {['January', 'February', 'March', 'April', 'May', 'June', 'July',
              'August', 'September', 'October', 'November', 'December']
              .map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </Field>
        {fiscalMonth !== '1' && (
          <p className="hint" style={{ marginTop: -6 }}>
            A year is named after the calendar year it starts in -- so "2026" runs from{' '}
            {['', 'January', 'February', 'March', 'April', 'May', 'June', 'July',
              'August', 'September', 'October', 'November', 'December'][Number(fiscalMonth)]} 2026
            to the month before it in 2027.
          </p>
        )}
      </div>

      <People />
      <UpdatePanel />
      <RecoveryCode />
      <AnotherClub />

      <OpeningBalances />


      <div className="card">
        <h2>Club logo</h2>
        <p className="muted small">
          Shown in the corner of every screen. A PNG with a transparent background looks best, but
          anything up to 4 MB will do. The image is copied into the club's own data folder, so it
          travels with the records.
        </p>
        <div className="row">
          <div style={{
            width: 108, height: 108, display: 'grid', placeItems: 'center',
            background: 'var(--brand-dark)', borderRadius: 'var(--radius)', padding: 10
          }}>
            {branding.data?.dataUrl
              ? <img src={branding.data.dataUrl} alt="Club logo"
                     style={{ maxWidth: '100%', maxHeight: '100%' }} />
              : <span className="small" style={{ color: '#8aa0bb' }}>No logo</span>}
          </div>
          <div>
            <button onClick={() => void pickLogo()}>Choose an image...</button>{' '}
            {branding.data?.dataUrl && (
              <button className="btn-danger" onClick={() => void dropLogo()}>Remove</button>
            )}
            <div className="hint" style={{ marginTop: 6 }}>
              Preview is on the same dark background the app uses.
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Recording dues in the books</h2>
        <p className="muted small">
          When a dues payment is recorded on the Dues screen, Club Manager can post it straight
          into the ledger, so the books and the roster cannot drift apart.
        </p>

        <Field label="">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={autopost} style={{ width: 'auto' }}
                   onChange={(e) => { setAutopost(e.target.checked); setSaved(false) }} />
            Post dues payments to the ledger automatically
          </label>
        </Field>

        <div className="field-row">
          <Field label="Dues income goes to">
            <AccountPicker accounts={accounts.data ?? []} kinds={['revenue']}
                           value={duesAccount}
                           onChange={(v) => { setDuesAccount(v); setSaved(false) }} />
          </Field>
          <Field label="Money received lands in"
                 hint="Undeposited Funds if you bank in batches; otherwise the bank account.">
            <AccountPicker accounts={accounts.data ?? []} kinds={['asset']}
                           value={receiptsAccount}
                           onChange={(v) => { setReceiptsAccount(v); setSaved(false) }} />
          </Field>
        </div>

        {autopost && (!duesAccount || !receiptsAccount) && (
          <Notice kind="warn" title="Both accounts are needed">
            Until these are chosen, dues payments are recorded against the member but not posted
            to the books. Nothing is guessed.
          </Notice>
        )}
      </div>

      <MembershipTypes types={types.data ?? []} onChanged={() => types.reload()} />

      <div className="card">
        <h2>How many backups to keep</h2>
        <div className="field-row">
          <Field label="Recent copies" hint="Always keep at least this many of the newest backups.">
            <input type="number" min={1} max={50} value={keepRolling}
                   onChange={(e) => { setKeepRolling(e.target.value); setSaved(false) }} />
          </Field>
          <Field label="Monthly copies"
                 hint="Plus one backup from each of this many past months, in case a problem goes unnoticed.">
            <input type="number" min={0} max={60} value={keepMonthly}
                   onChange={(e) => { setKeepMonthly(e.target.value); setSaved(false) }} />
          </Field>
        </div>
      </div>

      <div className="card">
        <h2>About this copy</h2>
        <table>
          <tbody>
            <tr>
              <td>Database format</td>
              <td className="num">version {health.data?.schemaVersion ?? '--'}</td>
            </tr>
            <tr>
              <td>Records are kept in</td>
              <td className="num mono small">
                {info().dataDir}
                {info().portable && <> <Chip kind="ok">portable</Chip></>}
              </td>
            </tr>
            <tr>
              <td>Books balance</td>
              <td className="num">
                {ledgerHealth.data
                  ? ledgerHealth.data.balanced
                    ? <Chip kind="ok">debits = credits</Chip>
                    : <Chip kind="bad">{ledgerHealth.data.unbalanced.length} out of balance</Chip>
                  : '--'}
              </td>
            </tr>
            <tr>
              <td>Health check</td>
              <td className="num">
                {health.data
                  ? health.data.integrity === 'ok'
                    ? <Chip kind="ok">healthy</Chip>
                    : <Chip kind="bad">{health.data.integrity}</Chip>
                  : '--'}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

function MembershipTypes({ types, onChanged }: { types: MembershipType[]; onChanged: () => void }) {
  const [edits, setEdits] = useState<Record<number, Partial<MembershipType>>>({})
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const value = <K extends keyof MembershipType>(t: MembershipType, k: K): MembershipType[K] =>
    (edits[t.id]?.[k] ?? t[k]) as MembershipType[K]

  const edit = <K extends keyof MembershipType>(id: number, k: K, v: MembershipType[K]) =>
    setEdits((p) => ({ ...p, [id]: { ...p[id], [k]: v } }))

  const saveOne = async (t: MembershipType) => {
    setBusy(true)
    setError(null)
    try {
      await api.updateMembershipType(t.id, {
        name: value(t, 'name'),
        annual_dues_cents: value(t, 'annual_dues_cents'),
        required_work_hours: value(t, 'required_work_hours'),
        covers_household: value(t, 'covers_household'),
        active: value(t, 'active')
      })
      setEdits((p) => { const n = { ...p }; delete n[t.id]; return n })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.createMembershipType({ name: newName.trim(), sort_order: (types.length + 1) * 10 })
      setNewName('')
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Membership types and dues</h2>
      <p className="muted small">
        Change a row and click Save on that row. Retiring a type keeps it on old records but hides
        it from new ones.
      </p>

      <ErrorBar error={error} />

      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th className="num" style={{ width: 120 }}>Annual dues</th>
            <th className="num" style={{ width: 100 }}>Work hrs</th>
            <th style={{ width: 120 }}>Covers</th>
            <th style={{ width: 150 }}></th>
          </tr>
        </thead>
        <tbody>
          {types.map((t) => {
            const dirty = edits[t.id] !== undefined
            return (
              <tr key={t.id}>
                <td>
                  <input value={value(t, 'name')} onChange={(e) => edit(t.id, 'name', e.target.value)} />
                  {t.active === 0 && <Chip kind="mute">retired</Chip>}
                </td>
                <td className="num">
                  <MoneyInput cents={value(t, 'annual_dues_cents')}
                              onChange={(c) => edit(t.id, 'annual_dues_cents', c)} />
                  {value(t, 'annual_dues_cents') === 0 && (
                    <div className="hint" style={{ color: 'var(--warn)' }}>{fmtMoney(0)}</div>
                  )}
                </td>
                <td className="num">
                  <input type="number" min={0} step={0.5} value={value(t, 'required_work_hours')}
                         onChange={(e) => edit(t.id, 'required_work_hours', Number(e.target.value))} />
                </td>
                <td>
                  <select value={value(t, 'covers_household')}
                          onChange={(e) => edit(t.id, 'covers_household', Number(e.target.value) as 0 | 1)}>
                    <option value={0}>One person</option>
                    <option value={1}>Household</option>
                  </select>
                </td>
                <td>
                  <div className="row">
                    <button className="btn-sm btn-primary" disabled={!dirty || busy}
                            onClick={() => void saveOne(t)}>Save</button>
                    <button className="btn-sm" disabled={busy}
                            onClick={() => { edit(t.id, 'active', t.active === 1 ? 0 : 1) }}>
                      {value(t, 'active') === 1 ? 'Retire' : 'Restore'}
                    </button>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 14 }}>
        <input placeholder="Add another membership type" value={newName}
               onChange={(e) => setNewName(e.target.value)} style={{ flex: 1, maxWidth: 320 }} />
        <button disabled={!newName.trim() || busy} onClick={() => void add()}>Add</button>
      </div>
    </div>
  )
}


function AccountPicker({ accounts, kinds, value, onChange }: {
  accounts: Account[]
  kinds: Array<Account['type']>
  value: string
  onChange: (v: string) => void
}) {
  const pool = accounts.filter((a) => kinds.includes(a.type) && a.active === 1)
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">-- not set --</option>
      {pool.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
    </select>
  )
}

/**
 * What was in each account on the day the club started using this app. The
 * other side is posted to Opening Balance Equity, so the books balance from
 * day one without the treasurer needing to know why.
 */
function OpeningBalances() {
  const data = useAsync(() => api.openingBalances(), [])
  const [asOf, setAsOf] = useState('')
  const [edits, setEdits] = useState<Record<number, number>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const rows = data.data?.accounts ?? []
  const date = asOf || data.data?.asOf || `${new Date().getFullYear()}-01-01`
  const valueOf = (id: number, posted: number): number => edits[id] ?? posted
  const total = rows.reduce((a, r) => a + valueOf(r.account_id, r.cents), 0)
  const dirty = Object.keys(edits).length > 0 || (asOf !== '' && asOf !== data.data?.asOf)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.saveOpeningBalances(date,
        rows.map((r) => ({ account_id: r.account_id, cents: valueOf(r.account_id, r.cents) })))
      setEdits({})
      setDone(true)
      data.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Starting balances</h2>
      <p className="muted small">
        What was actually in each account on the day the club started using Club Manager. Enter
        them once and the books balance from there. You can come back and correct these at any
        time -- it revises the same entry rather than adding another.
      </p>

      <ErrorBar error={error} />
      {done && !dirty && (
        <Notice kind="ok" title="Saved">
          Recorded as of {fmtDate(date)}. They show as the first line of each register.
        </Notice>
      )}

      <Field label="As at" hint="Usually the first day of the club's financial year.">
        <input type="date" value={date} style={{ maxWidth: 200 }}
               onChange={(e) => { setAsOf(e.target.value); setDone(false) }} />
      </Field>

      {rows.length === 0 ? (
        <p className="muted">
          No bank accounts yet. Add one under Accounts and tick "This is a bank or cash account".
        </p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th className="num" style={{ width: 160 }}>Balance on that day</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.account_id}>
                  <td><span className="muted mono small">{r.code}</span>&nbsp; {r.name}</td>
                  <td className="num">
                    <MoneyInput cents={valueOf(r.account_id, r.cents)}
                                onChange={(c) => {
                                  setEdits((p) => ({ ...p, [r.account_id]: c }))
                                  setDone(false)
                                }} />
                  </td>
                </tr>
              ))}
              <tr style={{ borderTop: '2px solid var(--line)' }}>
                <td><strong>Total</strong></td>
                <td className="num"><strong>{fmtMoney(total)}</strong></td>
              </tr>
            </tbody>
          </table>

          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? 'Saving...' : 'Save starting balances'}
            </button>
            {dirty && <span className="small muted">Not saved yet.</span>}
          </div>
        </>
      )}
    </div>
  )
}

/** Who can use the app, and what each of them is allowed to do. */
function People() {
  const users = useAsync(() => api.users(true), [])
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('volunteer')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pinFor, setPinFor] = useState<number | null>(null)
  const [newPin, setNewPin] = useState('')

  const ROLES: Role[] = ['treasurer', 'officer', 'volunteer']
  const LABEL: Record<Role, string> = {
    treasurer: 'Treasurer - everything, including the books and setup',
    officer: 'Officer - members, hours and taking payments',
    volunteer: 'Volunteer - hours and taking payments'
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await fn(); users.reload() }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  return (
    <div className="card">
      <h2>People</h2>
      <p className="muted small">
        Everyone who uses the app signs in with their own PIN, so the activity log records who
        actually did something. A PIN keeps a helper out of the books; it does not encrypt
        anything, so the laptop itself is still what protects the club's records.
      </p>

      <ErrorBar error={error} />

      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th style={{ width: 300 }}>Can do</th>
            <th style={{ width: 190 }} />
          </tr>
        </thead>
        <tbody>
          {(users.data ?? []).map((u) => (
            <tr key={u.id}>
              <td>
                <strong>{u.name}</strong>
                {u.active === 0 && <> <Chip kind="mute">switched off</Chip></>}
                {!u.hasPin && <> <Chip kind="warn">no PIN yet</Chip></>}
              </td>
              <td>
                <select value={u.role} disabled={busy}
                        onChange={(e) => void run(() => api.updateUser(u.id, { role: e.target.value }))}>
                  {ROLES.map((r) => <option key={r} value={r}>{LABEL[r]}</option>)}
                </select>
              </td>
              <td>
                <div className="row">
                  <button className="btn-sm" disabled={busy}
                          onClick={() => { setPinFor(pinFor === u.id ? null : u.id); setNewPin('') }}>
                    {u.hasPin ? 'Reset PIN' : 'Set PIN'}
                  </button>
                  <button className="btn-sm" disabled={busy}
                          onClick={() => void run(() => api.updateUser(u.id, { active: u.active === 1 ? 0 : 1 }))}>
                    {u.active === 1 ? 'Switch off' : 'Switch on'}
                  </button>
                </div>
                {pinFor === u.id && (
                  <div className="row" style={{ marginTop: 6 }}>
                    <input type="password" inputMode="numeric" maxLength={8} placeholder="New PIN"
                           value={newPin} style={{ width: 110 }}
                           onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} />
                    <button className="btn-sm btn-primary"
                            disabled={!/^\d{4,8}$/.test(newPin) || busy}
                            onClick={() => void run(async () => {
                              await api.setUserPin(u.id, newPin)
                              setPinFor(null); setNewPin('')
                            })}>
                      Save
                    </button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 14, alignItems: 'flex-end' }}>
        <div style={{ flex: 1, minWidth: 160 }}>
          <label>Add someone</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Their name" />
        </div>
        <div style={{ width: 230 }}>
          <label>Can do</label>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => <option key={r} value={r}>{LABEL[r]}</option>)}
          </select>
        </div>
        <div style={{ width: 120 }}>
          <label>PIN</label>
          <input type="password" inputMode="numeric" maxLength={8} value={pin}
                 onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="4-8 digits" />
        </div>
        <button className="btn-primary"
                disabled={!name.trim() || !/^\d{4,8}$/.test(pin) || busy}
                onClick={() => void run(async () => {
                  await api.createUser({ name: name.trim(), role, pin })
                  setName(''); setPin('')
                })}>
          Add
        </button>
      </div>
    </div>
  )
}

/**
 * Making a new recovery code, and the honest account of what it is for.
 *
 * There is deliberately no "show me the current code": it is stored hashed, the
 * same as a PIN, so the only thing that can be offered is a replacement. The
 * copy on disk is the one to go and read.
 */
function RecoveryCode() {
  const state = useAsync(() => api.recoveryState(), [])
  const [fresh, setFresh] = useState<{ code: string; path: string | null } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dataDir = info().dataDir

  const make = async () => {
    setBusy(true); setError(null)
    try {
      setFresh(await api.newRecoveryCode())
      setConfirming(false)
      state.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Recovery code</h2>
      <p className="muted small">
        If the treasurer forgets their PIN and nobody else can sign in, this code sets a new
        one from the sign-in screen. It is kept in a file called{' '}
        <span className="mono">recovery code.txt</span> in the club's records folder.
        {dataDir && (
          <>
            {' '}
            <button className="btn-link" onClick={() => void window.bfm.revealPath(dataDir)}>
              Open that folder
            </button>
          </>
        )}
      </p>

      <ErrorBar error={error} />

      {state.data && !state.data.exists && (
        <Notice kind="warn" title="No code yet">
          Make one now, before it is needed.
        </Notice>
      )}

      {state.data?.lastUsedAt && (
        <Notice kind="info" title="This code has been used">
          A PIN was reset with it on {fmtDate(state.data.lastUsedAt)}. If that was not the club,
          make a new one.
        </Notice>
      )}

      {fresh && (
        <Notice kind="ok" title="This is the new code -- the old one no longer works">
          <div className="mono" style={{ fontSize: 20, letterSpacing: '0.1em', margin: '8px 0' }}>
            {fresh.code}
          </div>
          {fresh.path
            ? <>Written to <span className="mono small">{fresh.path}</span>. Print a copy and keep
                it with the club's papers, so losing this computer does not lose the code.</>
            : <>Write it down now &mdash; it cannot be shown again.</>}
        </Notice>
      )}

      <p className="muted small">
        It is not what protects the records. The database is not encrypted, so whoever has this
        computer already has the club's books &mdash; the code only gets the treasurer back into
        the app. What it does keep out is someone at the keyboard during an event.
      </p>

      {confirming ? (
        <Notice kind="warn" title="The code that is written down now stops working">
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn-accent" disabled={busy} onClick={() => void make()}>
              {busy ? 'Making it...' : 'Yes, make a new code'}
            </button>
            <button onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </Notice>
      ) : (
        <button disabled={busy} onClick={() => (state.data?.exists ? setConfirming(true) : void make())}>
          {state.data?.exists ? 'Make a new recovery code' : 'Make a recovery code'}
        </button>
      )}
    </div>
  )
}

/**
 * Running a second club on the same computer.
 *
 * The obvious move -- install the app again somewhere else -- does not work,
 * and fails in the worst possible way: the records folder is worked out from
 * the application's name, not from where it was installed, so the second copy
 * opens the first club's books and the two clubs' accounts end up in one
 * ledger. One installation, one shortcut per club, and an update only has to
 * be installed once.
 */
function AnotherClub() {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<{ link: string; folder: string; inUse: boolean } | null>(null)
  const here = info().dataDir

  const make = async () => {
    setBusy(true); setError(null); setMade(null)
    try {
      const r = await window.bfm.addClubShortcut(name.trim())
      if (r === null) return                       // they cancelled the folder picker
      if ('error' in r) { setError(r.error); return }
      setMade(r)
      setName('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Another club on this computer</h2>
      <p className="muted small">
        Each club keeps its own books in its own folder, opened by its own shortcut.
        Do <strong>not</strong> install Club Manager a second time &mdash; a second copy reads
        the same records as this one, and the two clubs would end up mixed together in one
        ledger. One installation handles as many clubs as you like, and an update only has to
        be installed once.
      </p>
      <p className="muted small">
        This club&rsquo;s records are in <span className="mono">{here}</span>.
      </p>

      <ErrorBar error={error} />

      {made && (
        <Notice kind={made.inUse ? 'warn' : 'ok'}
                title={made.inUse ? 'That folder already holds a club' : 'Shortcut made'}>
          {made.inUse
            ? <>The shortcut will open the club already kept in{' '}
                <span className="mono small">{made.folder}</span> rather than starting a new one.
                If that was not what you meant, make another shortcut pointing at an empty folder.</>
            : <>Close Club Manager and double-click{' '}
                <span className="mono small">{made.link}</span> on your desktop. It opens an
                empty set of books and walks you through setting that club up. Records go
                in <span className="mono small">{made.folder}</span>.</>}
        </Notice>
      )}

      <div className="row" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <label>The other club&rsquo;s name</label>
          <input value={name} onChange={(e) => setName(e.target.value)}
                 placeholder="e.g. Riverbend Rod &amp; Gun Club" />
        </div>
        <button className="btn-primary" disabled={!name.trim() || busy}
                onClick={() => void make()}>
          {busy ? 'Working...' : 'Choose a folder and make a shortcut'}
        </button>
      </div>
      <p className="hint">
        Pick an empty folder &mdash; one per club. Both clubs can be open at the same time.
      </p>
    </div>
  )
}
