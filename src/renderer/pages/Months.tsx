import React, { useState } from 'react'
import { api, type ComparisonLine } from '../api.ts'
import { ErrorBar, Notice, fmtMoney, useAsync } from '../components/ui.tsx'
import LineChart from '../components/LineChart.tsx'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

/**
 * Several months side by side, with the trend under them.
 *
 * The monthly statement says what happened in one month and the year-on-year
 * page says what happened across years. Neither answers the question a
 * committee actually asks between those two: are we drifting? Three months on
 * the same rows, with the bank balance plotted under them, does.
 */
export default function Months({ termYear }: { termYear: number }) {
  const today = new Date()
  const [year, setYear] = useState(
    today.getFullYear() === termYear ? termYear : termYear)
  const [month, setMonth] = useState(
    today.getFullYear() === termYear ? today.getMonth() : 11)
  const [count, setCount] = useState(3)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const end = `${year}-${String(month + 1).padStart(2, '0')}`
  const settings = useAsync(() => api.getSettings(), [])
  const clubName = settings.data?.['club_name'] || 'Club'
  const r = useAsync(() => api.months(end, count), [end, count])

  const savePdf = async () => {
    setSaving(true)
    setSaved(null)
    try {
      const safe = `${clubName} ${count} months to ${end}`.replace(/[\\/:*?"<>|]/g, '-')
      const res = await window.bfm.savePdf({
        suggestedName: `${safe}.pdf`,
        title: `${clubName} - ${count} months to ${MONTHS[month]} ${year}`,
        landscape: count > 4
      })
      if (res) setSaved(res.path)
    } finally {
      setSaving(false)
    }
  }

  const d = r.data

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Last few months</h1>
          <p className="lede">
            The same accounts month beside month, so a drift shows up while there is still
            time to do something about it.
          </p>
        </div>
        <div className="row">
          <button className="btn-primary" disabled={saving || !d} onClick={() => void savePdf()}>
            {saving ? 'Making the PDF...' : 'Save as PDF'}
          </button>
          <button onClick={() => window.print()}>Print</button>
        </div>
      </div>

      <div className="print-only qb-title" style={{ marginBottom: 14 }}>
        <div className="club">{clubName}</div>
        <div className="what">Income &amp; Expenses by Month</div>
        <div className="when">
          {d ? `${d.months[0]?.label} through ${d.months.at(-1)?.label}` : ''}
        </div>
      </div>

      <div className="card card-tight no-print">
        <div className="row">
          <label style={{ margin: 0 }}>Ending with</label>
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))}
                  style={{ width: 150 }}>
            {MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
          </select>
          <input type="number" value={year} style={{ width: 100 }}
                 onChange={(e) => setYear(Number(e.target.value))} />
          <label style={{ margin: 0 }}>Months</label>
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}
                  style={{ width: 90 }}>
            {[3, 6, 12].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>

      <ErrorBar error={r.error ?? settings.error} />

      {saved && (
        <Notice kind="ok" title="PDF saved">
          <span className="mono small">{saved}</span>{' '}
          <button className="btn-link" onClick={() => void window.bfm.openPath(saved)}>Open it</button>
        </Notice>
      )}

      {r.loading && <p className="muted">Working it out...</p>}

      {d && (
        <>
          <div className="grid grid-3">
            <div className="card stat">
              <span className="k">Income</span>
              <span className="n">{fmtMoney(d.totals.income)}</span>
              <span className="sub">over {d.months.length} months</span>
            </div>
            <div className="card stat">
              <span className="k">Expenses</span>
              <span className="n">{fmtMoney(d.totals.expense)}</span>
            </div>
            <div className="card stat">
              <span className="k">Net</span>
              <span className="n">{fmtMoney(d.totals.net)}</span>
              <span className="sub">
                {d.totals.net < 0 ? 'the club spent more than it took in' : 'in hand'}
              </span>
            </div>
          </div>

          <div className="card">
            <h2>The trend</h2>
            <p className="muted small">
              What came in and what went out each month, with the bank balance at each month
              end. The balance is the line a committee recognises.
            </p>
            <LineChart
              labels={d.months.map((m) => m.short)}
              format={(v) => fmtMoney(v)}
              series={[
                { label: 'Income', values: d.income.totals },
                { label: 'Expenses', values: d.expenses.totals },
                { label: 'Bank balance', values: d.closingBank }
              ]}
            />
          </div>

          <div className="card">
            <h2>Month by month</h2>
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  {d.months.map((m) => (
                    <th key={m.key} className="num" style={{ width: 110 }}>{m.short}</th>
                  ))}
                  <th className="num" style={{ width: 120 }}>Total</th>
                </tr>
              </thead>
              <tbody>
                <Block title="Income" lines={d.income.lines} totals={d.income.totals} />
                <tr><td colSpan={d.months.length + 2} style={{ height: 10, border: 0 }} /></tr>
                <Block title="Expenses" lines={d.expenses.lines} totals={d.expenses.totals} />
                <tr style={{ borderTop: '3px double var(--ink)' }}>
                  <td><strong>Net income or (loss)</strong></td>
                  {d.net.map((v, i) => (
                    <td key={i} className="num"><strong>{fmtMoney(v)}</strong></td>
                  ))}
                  <td className="num"><strong>{fmtMoney(d.totals.net)}</strong></td>
                </tr>
                <tr>
                  <td className="muted small">Bank balance at month end</td>
                  {d.closingBank.map((v, i) => (
                    <td key={i} className="num muted small">{fmtMoney(v)}</td>
                  ))}
                  <td className="num muted small">--</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}

function Block({ title, lines, totals }: {
  title: string
  lines: ComparisonLine[]
  totals: number[]
}) {
  if (lines.length === 0) {
    return (
      <>
        <tr><th colSpan={totals.length + 2} style={{ position: 'static' }}>{title}</th></tr>
        <tr><td colSpan={totals.length + 2} className="muted small">Nothing recorded.</td></tr>
      </>
    )
  }
  return (
    <>
      <tr><th colSpan={totals.length + 2} style={{ position: 'static' }}>{title}</th></tr>
      {lines.map((l) => (
        <tr key={l.id}>
          <td style={{ paddingLeft: 10 + l.depth * 20, fontWeight: l.isParent ? 600 : 400 }}>
            <span className="muted mono small">{l.code}</span>&nbsp; {l.name}
          </td>
          {l.amounts.map((v, i) => (
            <td key={i} className="num" style={{ fontWeight: l.isParent ? 600 : 400 }}>
              {v === 0 ? '--' : fmtMoney(v)}
            </td>
          ))}
          <td className="num" style={{ fontWeight: l.isParent ? 600 : 400 }}>
            {fmtMoney(l.amounts.reduce((a, v) => a + v, 0))}
          </td>
        </tr>
      ))}
      <tr style={{ borderTop: '2px solid var(--line)' }}>
        <td><strong>Total {title}</strong></td>
        {totals.map((v, i) => <td key={i} className="num"><strong>{fmtMoney(v)}</strong></td>)}
        <td className="num"><strong>{fmtMoney(totals.reduce((a, v) => a + v, 0))}</strong></td>
      </tr>
    </>
  )
}
