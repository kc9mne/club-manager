import React, { useMemo, useState } from 'react'
import { api, type Account, type FinancialPlan, type WorkbookReading } from '../api.ts'
import { Chip, ErrorBar, Field, Notice, fmtMoney, useAsync } from '../components/ui.tsx'
import { categoryKey } from '../../shared/types.ts'

const STEPS = ['Choose the spreadsheet', 'Match the columns', 'Check and import'] as const

export default function ImportBooks() {
  const [step, setStep] = useState(0)
  const [book, setBook] = useState<WorkbookReading | null>(null)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [bank, setBank] = useState<number | ''>('')
  const [plan, setPlan] = useState<FinancialPlan | null>(null)
  const [done, setDone] =
    useState<{ posted: number; updated: number; alreadyImported: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const accounts = useAsync(() => api.accounts(), [])
  const banks = useMemo(() => (accounts.data ?? []).filter((a) => a.is_bank === 1), [accounts.data])

  /**
   * Every category column, once per register it appears in.
   *
   * Not deduplicated by name alone: "Ammunition" is both something the club
   * sells and something it buys, and the two belong to different accounts.
   * Collapsing them into one row sent one register's money to the other's
   * account, which left income negative while the net stayed right.
   */
  const headers = useMemo(() => {
    const out: Array<{ header: string; kind: 'income' | 'expense' }> = []
    for (const l of book?.layouts ?? []) {
      for (const c of l.categories) {
        if (!out.some((h) => h.header === c.header && h.kind === l.kind)) {
          out.push({ header: c.header, kind: l.kind })
        }
      }
    }
    return out
  }, [book])

  const choose = async () => {
    setError(null)
    setBusy(true)
    try {
      const reading = await window.bfm.chooseWorkbook()
      if (!reading) return
      setBook(reading)
      setDone(null)

      const cats: Array<{ header: string; kind: string }> = []
      for (const l of reading.layouts) {
        for (const c of l.categories) {
          if (!cats.some((x) => x.header === c.header && x.kind === l.kind)) {
            cats.push({ header: c.header, kind: l.kind })
          }
        }
      }
      setMapping(await api.guessFinancialMapping(cats))
      setBank((b) => (b === '' ? (banks[0]?.id ?? '') : b))
      setStep(1)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const review = async () => {
    if (!book || bank === '') return
    setBusy(true)
    setError(null)
    try {
      setPlan(await api.planFinancialImport(book.rows, mapping, bank))
      setStep(2)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    if (!book || bank === '') return
    setBusy(true)
    setError(null)
    try {
      setDone(await api.applyFinancialImport(book.rows, mapping, bank))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const unmatched = headers.filter((h) => mapping[categoryKey(h.kind, h.header)] === undefined)
  const problems = (plan?.entries ?? []).filter((e) => e.issues.length > 0)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Import the books</h1>
          <p className="lede">
            Brings a club's existing bookkeeping spreadsheet in. Only the income and expenses
            registers are read &mdash; the monthly statement tabs are worked out from those, and
            Club Manager recalculates them, so importing them too would count everything twice.
          </p>
        </div>
      </div>

      <div className="steps">
        {STEPS.map((s, i) => (
          <div key={s} className={`step ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`}>
            <span className="dot">{i < step ? '✓' : i + 1}</span>{s}
          </div>
        ))}
      </div>

      <ErrorBar error={error ?? accounts.error} />

      {step === 0 && (
        <div className="card">
          <h2>Choose the club's spreadsheet</h2>
          <p className="muted">
            An Excel workbook (.xlsx). Nothing is changed in the file, and nothing is written
            here until you have seen exactly what would happen.
          </p>
          <button className="btn-primary" disabled={busy} onClick={() => void choose()}>
            {busy ? 'Reading...' : 'Choose a spreadsheet'}
          </button>
        </div>
      )}

      {step === 1 && book && (
        <>
          <div className="card">
            <h2>What was found</h2>
            <p className="muted small mono">{book.path}</p>
            <div className="grid grid-3" style={{ marginBottom: 12 }}>
              <div className="stat">
                <span className="k">Registers</span>
                <span className="n">{book.layouts.length}</span>
                <span className="sub">{book.layouts.map((l) => l.name).join(', ') || 'none'}</span>
              </div>
              <div className="stat">
                <span className="k">Transactions</span>
                <span className="n">{book.rows.length}</span>
              </div>
              <div className="stat">
                <span className="k">Tabs left alone</span>
                <span className="n">{book.skipped.length}</span>
                <span className="sub">statements and workings</span>
              </div>
            </div>

            <Reconciliation totals={book.totals ?? []} />

            {book.layouts.length === 0 && (
              <Notice kind="bad" title="No registers recognised">
                Club Manager looks for a tab with a date column, an amount column and a column
                per category. If this club's layout is different, send the file over and the
                importer can be taught it.
              </Notice>
            )}
          </div>

          <div className="card">
            <h2>Which account did the money move through?</h2>
            <Field label="Bank account"
                   hint="Every imported row posts against this account, the way the spreadsheet assumes.">
              <select value={bank} onChange={(e) => setBank(Number(e.target.value))}
                      style={{ maxWidth: 320 }}>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.code} - {b.name}</option>)}
              </select>
            </Field>
          </div>

          <div className="card">
            <h2>Match each column to an account</h2>
            <p className="muted small">
              Guessed from the column names. Anything left unmatched holds back only its own
              rows, not the whole import.
            </p>
            {unmatched.length > 0 && (
              <Notice kind="warn" title={`${unmatched.length} still to match`}>
                {unmatched.map((h) => `${h.header} (${h.kind})`).join(', ')}
              </Notice>
            )}

            <div className="grid grid-2">
              {headers.map((h) => {
                const key = categoryKey(h.kind, h.header)
                return (
                  <Field key={key} label={h.header}
                         hint={h.kind === 'income' ? 'from the income register'
                                                   : 'from the expenses register'}>
                    <AccountPick accounts={accounts.data ?? []} kind={h.kind}
                                 value={mapping[key]}
                                 onChange={(id) => setMapping((m) => {
                                   const next = { ...m }
                                   if (id === '') delete next[key]; else next[key] = id
                                   return next
                                 })} />
                  </Field>
                )
              })}
            </div>

            <div className="row" style={{ marginTop: 14 }}>
              <button onClick={() => { setStep(0); setBook(null) }}>Choose another file</button>
              <div className="spacer" />
              <button className="btn-primary" disabled={busy || bank === '' || book.rows.length === 0}
                      onClick={() => void review()}>
                {busy ? 'Working...' : 'See what would happen'}
              </button>
            </div>
          </div>
        </>
      )}

      {step === 2 && plan && !done && (
        <div className="card">
          <h2>What will happen</h2>
          <div className="grid grid-3" style={{ marginBottom: 14 }}>
            <div className="stat">
              <span className="k">Will be brought in</span>
              <span className="n">{plan.summary.willPost}</span>
              {plan.summary.willPost === 0 && plan.summary.willUpdate === 0
            && plan.summary.alreadyImported > 0 && (
            <Notice kind="warn" title="Nothing to do -- this file is already in">
              Every row of {book?.layouts.map((l) => l.name).join(' and ') || 'this file'} is
              already in the books, unchanged. If figures are still missing, they are in a
              different file: these workbooks hold one year each, and the file name does not
              always say which year is inside. Go back, choose the other spreadsheet, and check
              the registers named on the first step.
            </Notice>
          )}

          {plan.summary.willUpdate > 0 && (
                <span className="sub">plus {plan.summary.willUpdate} to update</span>
              )}
              <span className="sub">
                {plan.summary.years.length > 0 ? plan.summary.years.join(', ') : 'no years'}
              </span>
            </div>
            <div className="stat">
              <span className="k">Income</span>
              <span className="n">{fmtMoney(plan.summary.incomeCents)}</span>
            </div>
            <div className="stat">
              <span className="k">Expenses</span>
              <span className="n">{fmtMoney(plan.summary.expenseCents)}</span>
            </div>
          </div>

          {plan.summary.willPost === 0 && plan.summary.willUpdate === 0
            && plan.summary.alreadyImported > 0 && (
            <Notice kind="warn" title="Nothing to do -- this file is already in">
              Every row of {book?.layouts.map((l) => l.name).join(' and ') || 'this file'} is
              already in the books, unchanged. If figures are still missing, they are in a
              different file: these workbooks hold one year each, and the file name does not
              always say which year is inside. Go back, choose the other spreadsheet, and check
              the registers named on the first step.
            </Notice>
          )}

          {plan.summary.willUpdate > 0 && (
            <Notice kind="warn" title={`${plan.summary.willUpdate} rows have changed since they were imported`}>
              The spreadsheet now says something different for these. Importing replaces each
              entry with what the row says now; the old figures stay in the activity log.
            </Notice>
          )}

          {plan.summary.alreadyImported > 0 && (
            <Notice kind="info" title={`${plan.summary.alreadyImported} already brought in before`}>
              Those rows are left exactly as they are. Importing the same spreadsheet again after
              adding to it brings in only the new rows, so this is safe to repeat.
            </Notice>
          )}

          {plan.summary.skipped > 0 && (
            <Notice kind="warn" title={`${plan.summary.skipped} rows will be left out`}>
              Fix them in the spreadsheet, or match the missing columns, and import again.
            </Notice>
          )}

          {problems.length > 0 && (
            <>
              <h3>Rows worth a look</h3>
              <div className="table-wrap" style={{ maxHeight: '34vh' }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 150 }}>Where</th>
                      <th style={{ width: 90 }}>Action</th>
                      <th>What was found</th>
                    </tr>
                  </thead>
                  <tbody>
                    {problems.map((e) => (
                      <tr key={`${e.sheet}-${e.excelRow}`}>
                        <td className="mono small">{e.sheet} row {e.excelRow}</td>
                        <td>
                          {e.action === 'post' ? <Chip kind="warn">import</Chip>
                            : e.action === 'changed' ? <Chip kind="warn">update</Chip>
                            : e.action === 'already' ? <Chip kind="mute">already in</Chip>
                            : <Chip kind="bad">skip</Chip>}
                        </td>
                        <td className="small">{e.issues.join(' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="row" style={{ marginTop: 16 }}>
            <button onClick={() => setStep(1)}>Back to the columns</button>
            <div className="spacer" />
            <button className="btn-accent"
                    disabled={busy || (plan.summary.willPost + plan.summary.willUpdate) === 0}
                    onClick={() => void apply()}>
              {busy ? 'Importing...'
                : plan.summary.willUpdate > 0
                  ? `Import ${plan.summary.willPost} and update ${plan.summary.willUpdate}`
                  : `Import ${plan.summary.willPost} transactions`}
            </button>
          </div>
        </div>
      )}

      {done && (
        <div className="card">
          <Notice kind="ok" title="Import finished">
            {done.posted} transaction{done.posted === 1 ? '' : 's'} brought in.
            {done.updated > 0 && ` ${done.updated} changed since last time and ${done.updated === 1 ? 'was' : 'were'} replaced.`}
            {done.alreadyImported > 0 && ` ${done.alreadyImported} were already here and were left alone.`}
          </Notice>
          <p className="muted small">
            The monthly statement and the year-on-year page now cover these years. Every row is in
            the activity log, so the whole import can be traced or undone.
          </p>
          <div className="row">
            <button onClick={() => { setStep(0); setBook(null); setPlan(null); setDone(null) }}>
              Import another spreadsheet
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * Each register against its own totals row.
 *
 * The per-row check figure cannot catch the failure that matters most here: a
 * row skipped entirely. A dropped row takes its check figure with it, so every
 * row that was read still balances and the import looks clean while the books
 * are quietly short. This is the check that notices -- and it is shown even
 * when everything agrees, because "it matched" is the reassurance a treasurer
 * is actually after before letting a year of figures in.
 */
function Reconciliation({ totals }: {
  totals: Array<{ sheet: string; statedCents: number | null; readCents: number }>
}) {
  if (totals.length === 0) return null
  const off = totals.filter((t) => t.statedCents !== null && t.statedCents !== t.readCents)
  const checked = totals.filter((t) => t.statedCents !== null)
  const unchecked = totals.filter((t) => t.statedCents === null)

  const table = (
    <table style={{ marginTop: 8 }}>
      <thead>
        <tr>
          <th>Register</th>
          <th className="num" style={{ width: 150 }}>The sheet's total</th>
          <th className="num" style={{ width: 150 }}>What was read</th>
          <th style={{ width: 120 }} />
        </tr>
      </thead>
      <tbody>
        {totals.map((t) => (
          <tr key={t.sheet}>
            <td>{t.sheet}</td>
            <td className="num">{t.statedCents === null ? '--' : fmtMoney(t.statedCents)}</td>
            <td className="num">{fmtMoney(t.readCents)}</td>
            <td>
              {t.statedCents === null ? <Chip kind="mute">no total row</Chip>
                : t.statedCents === t.readCents ? <Chip kind="ok">matches</Chip>
                : <Chip kind="bad">out by {fmtMoney(t.readCents - t.statedCents)}</Chip>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )

  if (off.length > 0) {
    return (
      <Notice kind="bad" title="A register does not add up to its own total">
        Some rows were not recognised, so bringing this in would leave the books short.
        Send the file over rather than importing it.
        {table}
      </Notice>
    )
  }
  if (checked.length > 0 && unchecked.length === 0) {
    return (
      <Notice kind="ok" title="Every register matches its own total">
        What was read adds up to exactly what each tab says it should.
        {table}
      </Notice>
    )
  }
  return (
    <Notice kind="warn" title="Not every register could be checked">
      A tab with no total row of its own cannot be checked for rows that were missed.
      {table}
    </Notice>
  )
}

function AccountPick({ accounts, kind, value, onChange }: {
  accounts: Account[]
  kind: 'income' | 'expense'
  value: number | undefined
  onChange: (id: number | '') => void
}) {
  const wanted = kind === 'income' ? 'revenue' : 'expense'
  const preferred = accounts.filter((a) => a.type === wanted)
  const others = accounts.filter((a) => a.type !== wanted && a.is_bank === 0)
  return (
    <select value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}>
      <option value="">-- not matched --</option>
      <optgroup label={kind === 'income' ? 'Income accounts' : 'Expense accounts'}>
        {preferred.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
      </optgroup>
      <optgroup label="Other accounts">
        {others.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
      </optgroup>
    </select>
  )
}
