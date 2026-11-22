import React, { useState } from 'react'
import { api, info, type Account } from '../api.ts'
import { Chip, ErrorBar, Field, MoneyInput, Notice, fmtMoney, useAsync } from '../components/ui.tsx'
import type { MembershipType } from '../../shared/types'

export default function Settings({ settings, onSaved }: {
  settings: Record<string, string>
  onSaved: () => void
}) {
  const [clubName, setClubName] = useState(settings['club_name'] ?? '')
  const [operator, setOperator] = useState(settings['operator_name'] ?? '')
  const [termYear, setTermYear] = useState(settings['current_term_year'] ?? '')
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
      </div>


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
            background: 'var(--green-dark)', borderRadius: 'var(--radius)', padding: 10
          }}>
            {branding.data?.dataUrl
              ? <img src={branding.data.dataUrl} alt="Club logo"
                     style={{ maxWidth: '100%', maxHeight: '100%' }} />
              : <span className="small" style={{ color: '#9db3a4' }}>No logo</span>}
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
