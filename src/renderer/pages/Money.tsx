import React, { useMemo, useState } from 'react'
import { api, type Account, type MemberScope, type RegisterRow } from '../api.ts'
import { Chip, Drawer, Empty, ErrorBar, Field, MoneyInput, Notice, fmtDate, fmtDateTime, fmtMoney, useAsync }
  from '../components/ui.tsx'

type Kind = 'in' | 'out' | 'transfer'

interface Split {
  key: number
  account_id: number | ''
  cents: number
  memo: string
  scope: MemberScope
}

interface Draft {
  id?: number
  kind: Kind
  date: string
  bank_id: number | ''
  to_bank_id: number | ''
  payee: string
  reference: string
  memo: string
  amount: number
  splits: Split[]
}

let splitKey = 1
const newSplit = (): Split => ({ key: splitKey++, account_id: '', cents: 0, memo: '', scope: 'n/a' })

const today = () => new Date().toISOString().slice(0, 10)

const emptyDraft = (bankId: number | ''): Draft => ({
  kind: 'in', date: today(), bank_id: bankId, to_bank_id: '',
  payee: '', reference: '', memo: '', amount: 0, splits: [newSplit()]
})

/** Category accounts, nested under their parent, excluding the bank accounts. */
function categoryOptions(accounts: Account[], kind: Kind): Account[] {
  const wanted: Array<Account['type']> =
    kind === 'in' ? ['revenue', 'asset', 'liability', 'net_assets'] : ['expense', 'asset', 'liability', 'net_assets']
  const pool = accounts.filter((a) => wanted.includes(a.type) && a.is_bank === 0)
  const byParent = new Map<number | null, Account[]>()
  for (const a of pool) {
    const k = a.parent_id ?? null
    byParent.set(k, [...(byParent.get(k) ?? []), a])
  }
  const out: Account[] = []
  const walk = (parent: number | null) => {
    for (const a of (byParent.get(parent) ?? []).sort((x, y) => x.sort_order - y.sort_order)) {
      out.push(a)
      walk(a.id)
    }
  }
  // preferred type first so the common choice is at the top of the list
  walk(null)
  return out.sort((a, b) => {
    const pri = (x: Account) => (kind === 'in' ? (x.type === 'revenue' ? 0 : 1) : (x.type === 'expense' ? 0 : 1))
    return pri(a) - pri(b) || a.sort_order - b.sort_order
  })
}

function depthOf(a: Account, all: Account[]): number {
  let d = 0
  let cur = a
  while (cur.parent_id) {
    const parent = all.find((x) => x.id === cur.parent_id)
    if (!parent) break
    cur = parent
    d++
  }
  return d
}

export default function Money() {
  const accounts = useAsync(() => api.accounts(), [])
  const banks = useMemo(
    () => (accounts.data ?? []).filter((a) => a.is_bank === 1),
    [accounts.data]
  )
  /**
   * Everything else, so "what went through Ammunition this year" is a question
   * this page can answer. Only a bank account has a statement to reconcile
   * against or transactions to record into, so those parts go away when one of
   * these is picked and the page becomes a log.
   */
  const others = useMemo(
    () => (accounts.data ?? []).filter((a) => a.is_bank === 0),
    [accounts.data]
  )
  const [bankId, setBankId] = useState<number | ''>('')
  const active = bankId === '' ? banks[0]?.id : bankId
  const activeAccount = useMemo(
    () => (accounts.data ?? []).find((a) => a.id === active),
    [accounts.data, active]
  )
  const isBank = activeAccount?.is_bank === 1
  // Income, what the club owes and what it has put by all run the other way up:
  // a credit is a plus. Assets and costs run the way a bank does.
  const accountSign = activeAccount
    && ['revenue', 'liability', 'net_assets'].includes(activeAccount.type) ? -1 : 1

  const [query, setQuery] = useState('')
  const rows = useAsync(
    () => (active ? api.register(active) : Promise.resolve([] as RegisterRow[])),
    [active]
  )
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const settings = useAsync(() => api.getSettings(), [])
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const clubName = settings.data?.['club_name'] || 'Club'
  const accountName = activeAccount?.name ?? 'Account'

  const savePdf = async () => {
    setSaving(true)
    setSaved(null)
    try {
      const safe = `${clubName} ${accountName} register`.replace(/[\/:*?"<>|]/g, '-')
      const r = await window.bfm.savePdf({
        suggestedName: `${safe}.pdf`,
        title: `${clubName} - ${accountName}`,
        landscape: true
      })
      if (r) setSaved(r.path)
    } finally {
      setSaving(false)
    }
  }

  /**
   * The register, newest at the top.
   *
   * The running balance is still worked out oldest to newest on the way in --
   * only the order it is shown in changes, so each row still says what the
   * account held after that transaction, and the balance she wants is the
   * first one she sees rather than the one at the bottom of a year.
   */
  const visible = useMemo(() => {
    const all = rows.data ?? []
    const q = query.trim().toLowerCase()
    const matching = q === ''
      ? all
      : all.filter((r) => {
        // Amounts are matched on the figure as it is written, so "1,250" and
        // "1250" both find it, and so does a bare "250".
        const money = (c: number): string =>
          c ? `${(c / 100).toFixed(2)} ${fmtMoney(c)}` : ''
        return [
          r.payee, r.memo, r.reference, r.other_accounts,
          r.entry_date, fmtDate(r.entry_date),
          money(r.debit_cents), money(r.credit_cents)
        ].some((f) => String(f ?? '').toLowerCase().includes(q))
      })
    return [...matching].reverse()
  }, [rows.data, query])

  const balance = rows.data?.length ? rows.data[rows.data.length - 1]!.running_cents : 0
  const uncleared = (rows.data ?? []).filter((r) => !r.cleared_on).length

  const openEdit = async (row: RegisterRow) => {
    setError(null)
    const entry = await api.entry(row.entry_id)
    const bankLine = entry.lines.find((l) => l.account_id === active)!
    const others = entry.lines.filter((l) => l.id !== bankLine.id)
    const isIn = bankLine.debit_cents > 0
    setDraft({
      id: entry.id,
      kind: 'in',
      date: entry.entry_date,
      bank_id: active!,
      to_bank_id: '',
      payee: entry.payee ?? '',
      reference: entry.reference ?? '',
      memo: entry.memo ?? '',
      amount: isIn ? bankLine.debit_cents : bankLine.credit_cents,
      splits: others.map((l) => ({
        key: splitKey++,
        account_id: l.account_id,
        cents: isIn ? l.credit_cents - l.debit_cents : l.debit_cents - l.credit_cents,
        memo: l.memo ?? '',
        scope: l.member_scope
      }))
    })
    setDraft((d) => (d ? { ...d, kind: isIn ? 'in' : 'out' } : d))
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Money</h1>
          <p className="lede">
            {isBank
              ? `The club's bank register. Record what came in and what went out; the double-entry
                 bookkeeping happens behind the scenes.`
              : `Everything that went through this account. Transactions are recorded and changed
                 from the bank account they passed through, so this is a log to read, not to edit.`}
          </p>
        </div>
        <div className="row">
          {isBank && (
            <button className="btn-primary" disabled={!active}
                    onClick={() => { setError(null); setDraft(emptyDraft(active ?? '')) }}>
              Record a transaction
            </button>
          )}
          <button disabled={!active || saving} onClick={() => void savePdf()}>
            {saving ? 'Making the PDF...' : 'Save as PDF'}
          </button>
        </div>
      </div>

      {/* only on paper and in the PDF */}
      <div className="print-only print-head">
        <div className="club">{clubName}</div>
        <div className="what">{accountName} &mdash; register</div>
        <div className="when">
          Balance {fmtMoney(balance)}. Prepared {fmtDateTime(new Date().toISOString())}.
        </div>
      </div>

      {saved && (
        <Notice kind="ok" title="PDF saved">
          <span className="mono small">{saved}</span>{' '}
          <button className="btn-link" onClick={() => void window.bfm.openPath(saved)}>Open it</button>
        </Notice>
      )}

      <ErrorBar error={error ?? accounts.error ?? rows.error} />

      {banks.length === 0 && !accounts.loading && (
        <Notice kind="warn" title="No bank accounts set up">
          Add an account marked as a bank account under Accounts first.
        </Notice>
      )}

      <div className="grid grid-3">
        <div className="card stat">
          <span className="k">Balance</span>
          <span className="n">{fmtMoney(balance)}</span>
          <span className="sub">{activeAccount?.name ?? '--'}</span>
        </div>
        <div className="card stat">
          <span className="k">Transactions</span>
          <span className="n">{rows.data?.length ?? 0}</span>
        </div>
        {isBank ? (
          <div className="card stat">
            <span className="k">Not yet cleared</span>
            <span className="n">{uncleared}</span>
            <span className="sub">tick them off against the statement</span>
          </div>
        ) : (
          <div className="card stat">
            <span className="k">Account</span>
            <span className="n mono" style={{ fontSize: 22 }}>{activeAccount?.code ?? '--'}</span>
            <span className="sub">a log, not a bank register</span>
          </div>
        )}
      </div>

      <div className="card card-tight no-print">
        <div className="row">
          <label style={{ margin: 0 }}>Account</label>
          <select value={active ?? ''} onChange={(e) => setBankId(Number(e.target.value))}
                  style={{ width: 280 }}>
            <optgroup label="Bank and cash">
              {banks.map((b) => <option key={b.id} value={b.id}>{b.code} - {b.name}</option>)}
            </optgroup>
            <optgroup label="Everything else">
              {others.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
            </optgroup>
          </select>
          <label style={{ margin: 0 }}>Find</label>
          <input value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: 1, minWidth: 180 }}
                 placeholder="A name, a note, a cheque number, a category, an amount" />
          {query !== '' && (
            <>
              <button onClick={() => setQuery('')}>Clear</button>
              <span className="muted small">
                {visible.length} of {(rows.data ?? []).length}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="card">
        {rows.loading ? (
          <p className="muted">Loading...</p>
        ) : visible.length === 0 ? (
          // A search that finds nothing is not an empty register, and saying
          // "record the club's first deposit" to someone with four years of
          // books reads as though something has been lost.
          query.trim() !== '' ? (
            <Empty title={`Nothing matches "${query.trim()}"`}>
              <p className="muted">
                Try part of a name, a note, a cheque number, a category or an amount.{' '}
                <button className="btn-link" onClick={() => setQuery('')}>Show everything</button>
              </p>
            </Empty>
          ) : (
            <Empty title="Nothing recorded yet">
              <p className="muted">Record the club's first deposit or payment to get started.</p>
            </Empty>
          )
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 96 }}>Date</th>
                  <th>Who / what</th>
                  <th>Category</th>
                  <th style={{ width: 70 }}>Ref</th>
                  {isBank ? (
                    <>
                      <th className="num" style={{ width: 95 }}>In</th>
                      <th className="num" style={{ width: 95 }}>Out</th>
                    </>
                  ) : (
                    <th className="num" style={{ width: 110 }}>Amount</th>
                  )}
                  <th className="num" style={{ width: 105 }}>Balance</th>
                  {isBank && <th style={{ width: 44 }}>Clr</th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.line_id}>
                    <td className="nowrap small" style={{ cursor: isBank ? 'pointer' : 'default' }}
                        onClick={() => { if (isBank) void openEdit(r) }}>{fmtDate(r.entry_date)}</td>
                    <td style={{ cursor: isBank ? 'pointer' : 'default' }}
                        onClick={() => { if (isBank) void openEdit(r) }}>
                      <strong>{r.payee || r.memo || '--'}</strong>
                      {/* Imports often carry the same text as both, and printing
                          it twice makes the register look like a duplicate. */}
                      {r.payee && r.memo && r.memo.trim() !== r.payee.trim() && (
                        <div className="muted small">{r.memo}</div>
                      )}
                      {r.source === 'dues' && <> <Chip kind="mute">from dues</Chip></>}
                    </td>
                    <td className="small muted">{r.other_accounts ?? '--'}</td>
                    <td className="small mono">{r.reference ?? ''}</td>
                    {isBank ? (
                      <>
                        <td className="num">{r.debit_cents ? fmtMoney(r.debit_cents) : ''}</td>
                        <td className="num">{r.credit_cents ? fmtMoney(r.credit_cents) : ''}</td>
                      </>
                    ) : (
                      <td className="num">{fmtMoney(accountSign * (r.debit_cents - r.credit_cents))}</td>
                    )}
                    <td className="num">{fmtMoney(r.running_cents)}</td>
                    {isBank && (
                    <td>
                      <input type="checkbox" style={{ width: 'auto' }} checked={!!r.cleared_on}
                             title={r.cleared_on ? `Cleared ${fmtDate(r.cleared_on)}` : 'Not cleared'}
                             onChange={(e) => void api
                               .setCleared(r.line_id, e.target.checked ? today() : null)
                               .then(() => rows.reload())} />
                    </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {draft && (
        <TransactionDrawer
          draft={draft}
          setDraft={setDraft}
          accounts={accounts.data ?? []}
          banks={banks}
          onClose={() => setDraft(null)}
          onSaved={() => { setDraft(null); rows.reload() }}
          onError={setError}
        />
      )}
    </>
  )
}

function TransactionDrawer({ draft, setDraft, accounts, banks, onClose, onSaved, onError }: {
  draft: Draft
  setDraft: React.Dispatch<React.SetStateAction<Draft | null>>
  accounts: Account[]
  banks: Account[]
  onClose: () => void
  onSaved: () => void
  onError: (e: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d))

  const options = useMemo(() => categoryOptions(accounts, draft.kind), [accounts, draft.kind])
  const floatAccount = useMemo(() => accounts.find((a) => a.startup_funds === 1), [accounts])
  const floatName = floatAccount ? `${floatAccount.code} - ${floatAccount.name}` : ''
  const floatOut = useAsync(
    () => (floatAccount ? api.accountBalance(floatAccount.id) : Promise.resolve(0)),
    [floatAccount?.id]
  ).data ?? 0
  const allocated = draft.splits.reduce((a, s) => a + s.cents, 0)
  const remaining = draft.amount - allocated
  const isTransfer = draft.kind === 'transfer'

  const canSave = isTransfer
    ? draft.amount > 0 && draft.bank_id !== '' && draft.to_bank_id !== '' && draft.bank_id !== draft.to_bank_id
    : draft.amount > 0 && remaining === 0 && draft.splits.every((s) => s.account_id !== '' && s.cents !== 0)

  const save = async () => {
    setBusy(true)
    setLocalError(null)
    try {
      const lines = isTransfer
        ? [
            { account_id: draft.to_bank_id, debit_cents: draft.amount },
            { account_id: draft.bank_id, credit_cents: draft.amount }
          ]
        : draft.kind === 'in'
          ? [
              { account_id: draft.bank_id, debit_cents: draft.amount },
              ...draft.splits.map((s) => s.cents >= 0
                ? { account_id: s.account_id, credit_cents: s.cents, memo: s.memo || null, member_scope: s.scope }
                : { account_id: s.account_id, debit_cents: -s.cents, memo: s.memo || null, member_scope: s.scope })
            ]
          : [
              ...draft.splits.map((s) => s.cents >= 0
                ? { account_id: s.account_id, debit_cents: s.cents, memo: s.memo || null, member_scope: s.scope }
                : { account_id: s.account_id, credit_cents: -s.cents, memo: s.memo || null, member_scope: s.scope }),
              { account_id: draft.bank_id, credit_cents: draft.amount }
            ]

      const body = {
        entry_date: draft.date,
        payee: draft.payee.trim() || null,
        reference: draft.reference.trim() || null,
        memo: draft.memo.trim() || null,
        lines
      }
      if (draft.id) await api.updateEntry(draft.id, body)
      else await api.postEntry(body)
      onError(null)
      onSaved()
    } catch (e) {
      setLocalError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const voidIt = async () => {
    if (!draft.id) return
    setBusy(true)
    try {
      await api.voidEntry(draft.id)
      onSaved()
    } catch (e) {
      setLocalError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      title={draft.id ? 'Edit transaction' : 'Record a transaction'}
      subtitle="Every change is kept in the activity log."
      onClose={onClose}
      footer={
        <>
          <button className="btn-primary" disabled={!canSave || busy} onClick={() => void save()}>
            {busy ? 'Saving...' : 'Save'}
          </button>
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          {draft.id && (
            <button className="btn-danger" disabled={busy} onClick={() => void voidIt()}>Void</button>
          )}
        </>
      }
    >
      <ErrorBar error={localError} />

      <div className="row" style={{ marginBottom: 16 }}>
        {(['in', 'out', 'transfer'] as Kind[]).map((k) => (
          <button key={k}
                  className={draft.kind === k ? 'btn-primary' : ''}
                  onClick={() => set('kind', k)}>
            {k === 'in' ? 'Money in' : k === 'out' ? 'Money out' : 'Transfer'}
          </button>
        ))}
      </div>

      <div className="field-row">
        <Field label="Date">
          <input type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} />
        </Field>
        <Field label={isTransfer ? 'Amount' : 'Total amount'}
               hint={isTransfer ? undefined : 'What actually hit the bank.'}>
          <MoneyInput cents={draft.amount} onChange={(c) => set('amount', c)} />
        </Field>
      </div>

      <Field label={isTransfer ? 'Out of' : 'Bank account'}>
        <select value={draft.bank_id} onChange={(e) => set('bank_id', Number(e.target.value))}>
          {banks.map((b) => <option key={b.id} value={b.id}>{b.code} - {b.name}</option>)}
        </select>
      </Field>

      {isTransfer ? (
        <Field label="Into">
          <select value={draft.to_bank_id}
                  onChange={(e) => set('to_bank_id', Number(e.target.value))}>
            <option value="">-- choose --</option>
            {banks.filter((b) => b.id !== draft.bank_id)
              .map((b) => <option key={b.id} value={b.id}>{b.code} - {b.name}</option>)}
          </select>
        </Field>
      ) : (
        <>
          <div className="field-row">
            <Field label={draft.kind === 'in' ? 'Received from' : 'Paid to'}>
              <input value={draft.payee} onChange={(e) => set('payee', e.target.value)}
                     placeholder={draft.kind === 'in' ? 'e.g. Jane Novak' : 'e.g. H & R Block'} />
            </Field>
            <Field label="Reference" hint="Check number, card, deposit slip.">
              <input value={draft.reference} onChange={(e) => set('reference', e.target.value)} />
            </Field>
          </div>

          <h3 style={{ marginTop: 18 }}>What was it for?</h3>
          <p className="muted small">
            Split it across as many categories as you need. A refund or correction can be entered
            as a negative amount.
          </p>

          {/* The question she had to ask: having taken a float out, how does it
              get back? It comes back inside the takings, as a line of its own.
              Saying so here beats saying it once in an email. */}
          {draft.kind === 'in' && floatOut > 0 && (
            <Notice kind="info" title={`${fmtMoney(floatOut)} of startup funds is still out`}>
              When it comes back, record it against <strong>{floatName}</strong> rather than as
              income &mdash; either as a line on this deposit, or as a deposit of its own. Either
              way returns the float and keeps the income figure to what was really taken. Whichever
              matches the bank statement is the one to use.
            </Notice>
          )}

          {draft.splits.map((s, i) => (
            <div key={s.key} className="row" style={{ marginBottom: 8, alignItems: 'flex-start' }}>
              <select value={s.account_id} style={{ flex: 1, minWidth: 180 }}
                      onChange={(e) => setDraft((d) => d && {
                        ...d,
                        splits: d.splits.map((x, j) =>
                          j === i ? { ...x, account_id: Number(e.target.value) } : x)
                      })}>
                <option value="">-- choose a category --</option>
                {options.map((a) => (
                  <option key={a.id} value={a.id}>
                    {' '.repeat(depthOf(a, accounts) * 3)}{a.code} - {a.name}
                  </option>
                ))}
              </select>

              <div style={{ width: 110 }}>
                <MoneyInput cents={s.cents}
                            onChange={(c) => setDraft((d) => d && {
                              ...d, splits: d.splits.map((x, j) => j === i ? { ...x, cents: c } : x)
                            })} />
              </div>

              {draft.kind === 'in' && (
                <select value={s.scope} style={{ width: 125 }}
                        title="Counts towards the non-member income test"
                        onChange={(e) => setDraft((d) => d && {
                          ...d,
                          splits: d.splits.map((x, j) =>
                            j === i ? { ...x, scope: e.target.value as MemberScope } : x)
                        })}>
                  <option value="n/a">Not set</option>
                  <option value="member">Member</option>
                  <option value="nonmember">Non-member</option>
                </select>
              )}

              {draft.splits.length > 1 && (
                <button className="btn-sm" title="Remove this line"
                        onClick={() => setDraft((d) => d && {
                          ...d, splits: d.splits.filter((_, j) => j !== i)
                        })}>×</button>
              )}
            </div>
          ))}

          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn-sm"
                    onClick={() => setDraft((d) => d && { ...d, splits: [...d.splits, newSplit()] })}>
              Add another category
            </button>
            <div className="spacer" />
            {remaining === 0 && draft.amount > 0 ? (
              <Chip kind="ok">fully allocated</Chip>
            ) : (
              <span className="small" style={{ color: 'var(--warn)' }}>
                {fmtMoney(Math.abs(remaining))} {remaining > 0 ? 'left to allocate' : 'over-allocated'}
              </span>
            )}
          </div>
        </>
      )}

      <Field label="Note">
        <input value={draft.memo} onChange={(e) => set('memo', e.target.value)} />
      </Field>
    </Drawer>
  )
}
