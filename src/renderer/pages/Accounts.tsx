import React, { useMemo, useState } from 'react'
import { api, type Account, type AccountType } from '../api.ts'
import { Chip, Drawer, ErrorBar, Field, Notice, useAsync } from '../components/ui.tsx'

const TYPE_LABEL: Record<AccountType, string> = {
  asset: 'Assets - what the club holds',
  liability: 'Liabilities - what the club owes',
  net_assets: 'Equity',
  revenue: 'Income',
  expense: 'Expenses'
}

const ORDER: AccountType[] = ['asset', 'liability', 'net_assets', 'revenue', 'expense']

interface Draft {
  id?: number
  parent_id: number | ''
  code: string
  name: string
  type: AccountType
  is_bank: boolean
  fundraising: boolean
  startup_funds: boolean
  description: string
  active: boolean
}

const emptyDraft = (type: AccountType): Draft => ({
  parent_id: '', code: '', name: '', type, is_bank: false, fundraising: false,
  startup_funds: false, description: '', active: true
})

/** Depth-first within a type, so children sit under their parent. */
function ordered(accounts: Account[], type: AccountType): Array<{ a: Account; depth: number }> {
  const pool = accounts.filter((a) => a.type === type)
  const byParent = new Map<number | null, Account[]>()
  for (const a of pool) {
    const k = pool.some((p) => p.id === a.parent_id) ? a.parent_id : null
    byParent.set(k, [...(byParent.get(k) ?? []), a])
  }
  const out: Array<{ a: Account; depth: number }> = []
  const walk = (parent: number | null, depth: number) => {
    for (const a of (byParent.get(parent) ?? []).sort((x, y) => x.sort_order - y.sort_order)) {
      out.push({ a, depth })
      walk(a.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

export default function Accounts() {
  const [showRetired, setShowRetired] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)

  const accounts = useAsync(() => api.accounts(true), [])
  const visible = useMemo(
    () => (accounts.data ?? []).filter((a) => showRetired || a.active === 1),
    [accounts.data, showRetired]
  )

  const openEdit = (a: Account) => {
    setError(null)
    setDraft({
      id: a.id,
      parent_id: a.parent_id ?? '',
      code: a.code,
      name: a.name,
      type: a.type,
      is_bank: a.is_bank === 1,
      fundraising: a.fundraising === 1,
      startup_funds: a.startup_funds === 1,
      description: a.description ?? '',
      active: a.active === 1
    })
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Accounts</h1>
          <p className="lede">
            The club's chart of accounts -- the categories every transaction is filed under.
            Rename them to match what the club already calls things.
          </p>
        </div>
        <button className="btn-primary" onClick={() => { setError(null); setDraft(emptyDraft('expense')) }}>
          Add an account
        </button>
      </div>

      <ErrorBar error={error ?? accounts.error} />

      <div className="card card-tight">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
          <input type="checkbox" checked={showRetired} style={{ width: 'auto' }}
                 onChange={(e) => setShowRetired(e.target.checked)} />
          Show retired accounts
        </label>
      </div>

      {ORDER.map((type) => {
        const rows = ordered(visible, type)
        if (rows.length === 0) return null
        return (
          <div className="card" key={type}>
            <h2>{TYPE_LABEL[type]}</h2>
            <table>
              <tbody>
                {rows.map(({ a, depth }) => (
                  <tr key={a.id} style={{ cursor: 'pointer' }} onClick={() => openEdit(a)}>
                    <td style={{ width: 80 }} className="mono muted small">{a.code}</td>
                    <td style={{ paddingLeft: 10 + depth * 22, fontWeight: depth === 0 ? 600 : 400 }}>
                      {a.name}
                      {a.description && <div className="muted small">{a.description}</div>}
                    </td>
                    <td style={{ width: 150 }}>
                      {a.is_bank === 1 && <Chip kind="ok">bank account</Chip>}
                      {a.fundraising === 1 && <Chip kind="mute">fundraising</Chip>}
                      {a.startup_funds === 1 && <Chip kind="mute">event float</Chip>}
                      {a.active === 0 && <Chip kind="mute">retired</Chip>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}

      {draft && (
        <AccountDrawer
          draft={draft}
          setDraft={setDraft}
          accounts={accounts.data ?? []}
          onClose={() => setDraft(null)}
          onSaved={() => { setDraft(null); accounts.reload() }}
          onError={setError}
        />
      )}
    </>
  )
}

function AccountDrawer({ draft, setDraft, accounts, onClose, onSaved, onError }: {
  draft: Draft
  setDraft: React.Dispatch<React.SetStateAction<Draft | null>>
  accounts: Account[]
  onClose: () => void
  onSaved: () => void
  onError: (e: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d))

  const parents = accounts.filter((a) => a.type === draft.type && a.id !== draft.id)
  const valid = draft.code.trim() !== '' && draft.name.trim() !== ''

  const save = async () => {
    setBusy(true)
    setLocalError(null)
    try {
      const body = {
        parent_id: draft.parent_id === '' ? null : draft.parent_id,
        code: draft.code.trim(),
        name: draft.name.trim(),
        type: draft.type,
        is_bank: draft.is_bank ? 1 : 0,
        fundraising: draft.fundraising ? 1 : 0,
        startup_funds: draft.startup_funds ? 1 : 0,
        description: draft.description.trim() || null,
        active: draft.active ? 1 : 0
      }
      if (draft.id) await api.updateAccount(draft.id, body)
      else await api.createAccount(body)
      onError(null)
      onSaved()
    } catch (e) {
      setLocalError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!draft.id) return
    setBusy(true)
    setLocalError(null)
    try {
      await api.deleteAccount(draft.id)
      onSaved()
    } catch (e) {
      setLocalError((e as Error).message)
      setConfirmDelete(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      title={draft.id ? draft.name || 'Account' : 'Add an account'}
      onClose={onClose}
      footer={
        <>
          <button className="btn-primary" disabled={!valid || busy} onClick={() => void save()}>
            {busy ? 'Saving...' : 'Save'}
          </button>
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          {draft.id && (
            confirmDelete
              ? <button className="btn-danger" disabled={busy} onClick={() => void remove()}>Really delete</button>
              : <button className="btn-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete</button>
          )}
        </>
      }
    >
      <ErrorBar error={localError} />

      {confirmDelete && (
        <Notice kind="warn" title="Deleting only works on an unused account">
          If anything has ever been posted here, the club needs it kept for past statements.
          Retire it instead -- it disappears from the pick-lists but the history stays intact.
        </Notice>
      )}

      <div className="field-row">
        <Field label="Code" hint="Any numbering the club likes, e.g. 5410.">
          <input value={draft.code} onChange={(e) => set('code', e.target.value)} />
        </Field>
        <Field label="Kind">
          <select value={draft.type} disabled={!!draft.id}
                  onChange={(e) => set('type', e.target.value as AccountType)}>
            {ORDER.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </Field>
      </div>
      {draft.id && (
        <p className="hint" style={{ marginTop: -8 }}>
          The kind cannot be changed once an account exists -- it would silently rewrite past
          statements. Retire it and make a new one instead.
        </p>
      )}

      <Field label="Name">
        <input value={draft.name} onChange={(e) => set('name', e.target.value)}
               placeholder="e.g. Targets" />
      </Field>

      <Field label="Sits under" hint="Leave blank for a top-level account. Totals roll up to the parent.">
        <select value={draft.parent_id}
                onChange={(e) => set('parent_id', e.target.value === '' ? '' : Number(e.target.value))}>
          <option value="">-- top level --</option>
          {parents.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
        </select>
      </Field>

      {draft.type === 'asset' && !draft.is_bank && (
        <Field label=""
               hint="Money taken out of the bank to make change at an event. It is not an expense -- it comes back in the deposit, and the statement says so while it is still out.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={draft.startup_funds} style={{ width: 'auto' }}
                   onChange={(e) => set('startup_funds', e.target.checked)} />
            This holds event startup funds (a change float)
          </label>
        </Field>
      )}

      {draft.type === 'asset' && (
        <Field label="" hint="Tick this for a real bank account with a statement to reconcile against.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={draft.is_bank} style={{ width: 'auto' }}
                   onChange={(e) => set('is_bank', e.target.checked)} />
            This is a bank or cash account
          </label>
        </Field>
      )}

      {(draft.type === 'revenue' || draft.type === 'expense') && (
        <Field label=""
               hint="Kept out of the income and expense totals on the printed statement and netted in a block of its own, so the figures show whether the club covers its own running costs. Ticking a group covers everything under it.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={draft.fundraising} style={{ width: 'auto' }}
                   onChange={(e) => set('fundraising', e.target.checked)} />
            This is fundraising &mdash; show it separately
          </label>
        </Field>
      )}

      <Field label="Note">
        <input value={draft.description} onChange={(e) => set('description', e.target.value)} />
      </Field>

      {draft.id && (
        <Field label="" hint="Retired accounts stay on old statements but are hidden when entering new transactions.">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 400 }}>
            <input type="checkbox" checked={draft.active} style={{ width: 'auto' }}
                   onChange={(e) => set('active', e.target.checked)} />
            In use
          </label>
        </Field>
      )}
    </Drawer>
  )
}
