import React, { useState } from 'react'
import { api, type Comparison as ComparisonData, type ComparisonLine } from '../api.ts'
import { Chip, Empty, ErrorBar, Notice, fmtDateTime, fmtMoney, useAsync } from '../components/ui.tsx'
import LineChart, { colorsFor } from '../components/LineChart.tsx'

type Measure = 'net' | 'income' | 'expense'

const MEASURE_LABEL: Record<Measure, string> = {
  net: 'Net income or loss',
  income: 'Income',
  expense: 'Expenses'
}

/** Money on an axis: no cents, and thousands shortened so labels do not collide. */
const axisMoney = (cents: number): string => {
  const d = cents / 100
  const sign = d < 0 ? '-' : ''
  const a = Math.abs(d)
  if (a >= 1000) return `${sign}$${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k`
  return `${sign}$${a.toFixed(0)}`
}

function Rows({ lines, years }: { lines: ComparisonLine[]; years: string[] }) {
  if (lines.length === 0) {
    return <tr><td colSpan={years.length + 2} className="muted small">Nothing recorded.</td></tr>
  }
  return (
    <>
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
          <td className="num">
            {l.change === 0 ? <span className="muted">--</span> : (
              <>
                {l.change > 0 ? '+' : ''}{fmtMoney(l.change)}
                {l.changePercent !== null && (
                  <div className="muted small">
                    {l.changePercent > 0 ? '+' : ''}{l.changePercent.toFixed(0)}%
                  </div>
                )}
              </>
            )}
          </td>
        </tr>
      ))}
    </>
  )
}

export default function Comparison() {
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [measure, setMeasure] = useState<Measure>('net')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const settings = useAsync(() => api.getSettings(), [])
  const clubName = settings.data?.['club_name'] || 'Club'
  const data = useAsync(() => api.comparison(`${year}-12-31`, 3), [year])
  const c: ComparisonData | null = data.data

  const savePdf = async () => {
    setSaving(true)
    setSaved(null)
    try {
      const safe = `${clubName} year comparison ${year}`.replace(/[\\/:*?"<>|]/g, '-')
      const r = await window.bfm.savePdf({
        suggestedName: `${safe}.pdf`,
        title: `${clubName} - year comparison`
      })
      if (r) setSaved(r.path)
    } finally {
      setSaving(false)
    }
  }

  const series = (c?.years ?? []).map((y, i) => ({
    label: y.label,
    values: (c?.monthly ?? []).map((m) =>
      measure === 'net' ? (m.net[i] ?? 0)
        : measure === 'income' ? (m.income[i] ?? 0)
        : (m.expense[i] ?? 0))
  }))

  const yearLabels = (c?.years ?? []).map((y) => y.label)
  const colors = colorsFor(yearLabels.length)
  const onlyOneYear = (c?.years.length ?? 0) < 2

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Year on year</h1>
          <p className="lede">
            The same accounts side by side across financial years, and how each month
            compared with the same month a year before.
          </p>
        </div>
        <div className="row">
          <button disabled={saving} onClick={() => void savePdf()}>
            {saving ? 'Making the PDF...' : 'Save as PDF'}
          </button>
        </div>
      </div>

      <div className="print-only print-head">
        <div className="club">{clubName}</div>
        <div className="what">Year on year &mdash; to {year}</div>
        <div className="when">Prepared {fmtDateTime(new Date().toISOString())}.</div>
      </div>

      <ErrorBar error={data.error} />

      {saved && (
        <Notice kind="ok" title="PDF saved">
          <span className="mono small">{saved}</span>{' '}
          <button className="btn-link" onClick={() => void window.bfm.openPath(saved)}>Open it</button>
        </Notice>
      )}

      <div className="card card-tight">
        <div className="row">
          <label style={{ margin: 0 }}>Up to year</label>
          <input type="number" value={year} style={{ width: 100 }}
                 onChange={(e) => setYear(Number(e.target.value))} />
          <div className="spacer" />
          {(['net', 'income', 'expense'] as Measure[]).map((m) => (
            <button key={m} className={measure === m ? 'btn-primary btn-sm' : 'btn-sm'}
                    onClick={() => setMeasure(m)}>
              {MEASURE_LABEL[m]}
            </button>
          ))}
        </div>
      </div>

      {data.loading && <p className="muted">Working it out...</p>}

      {c && onlyOneYear && (
        <Notice kind="info" title="Only one year of records so far">
          Club Manager compares whatever years it holds. As soon as there is a second
          year, this page fills in and the chart gets a line to compare against.
          Earlier years can be brought in by entering their opening balances and
          transactions, or left out entirely.
        </Notice>
      )}

      {c && c.monthly.some((m) => m.net.some((v) => v !== 0)) && (
        <div className="card">
          <h2>{MEASURE_LABEL[measure]} by month</h2>
          <LineChart
            series={series}
            labels={c.monthly.map((m) => m.label)}
            format={axisMoney}
            title={`Each financial year overlaid, lined up by its own first month. Hover a month for the figures.`}
          />
        </div>
      )}

      {c && (
        <div className="card">
          <h2>Account by account</h2>
          <p className="muted small">
            The change column compares {yearLabels.at(-1)} against{' '}
            {yearLabels.length > 1 ? yearLabels.at(-2) : 'the year before'}.
          </p>

          <table>
            <thead>
              <tr>
                <th>Account</th>
                {c.years.map((y, i) => (
                  <th key={y.label} className="num" style={{ width: 120 }}>
                    <span style={{
                      display: 'inline-block', width: 9, height: 9, borderRadius: 2,
                      background: colors[i], marginRight: 6
                    }} />
                    {y.label}
                  </th>
                ))}
                <th className="num" style={{ width: 130 }}>Change</th>
              </tr>
            </thead>
            <tbody>
              <tr><th colSpan={c.years.length + 2} style={{ position: 'static' }}>Income</th></tr>
              <Rows lines={c.income.lines} years={yearLabels} />
              <tr style={{ borderTop: '2px solid var(--line)' }}>
                <td><strong>Total income</strong></td>
                {c.income.totals.map((v, i) => (
                  <td key={i} className="num"><strong>{fmtMoney(v)}</strong></td>
                ))}
                <td className="num">
                  <strong>{fmtMoney((c.income.totals.at(-1) ?? 0) - (c.income.totals.at(-2) ?? 0))}</strong>
                </td>
              </tr>

              <tr><td colSpan={c.years.length + 2} style={{ height: 10, border: 0 }} /></tr>

              <tr><th colSpan={c.years.length + 2} style={{ position: 'static' }}>Expenses</th></tr>
              <Rows lines={c.expenses.lines} years={yearLabels} />
              <tr style={{ borderTop: '2px solid var(--line)' }}>
                <td><strong>Total expenses</strong></td>
                {c.expenses.totals.map((v, i) => (
                  <td key={i} className="num"><strong>{fmtMoney(v)}</strong></td>
                ))}
                <td className="num">
                  <strong>{fmtMoney((c.expenses.totals.at(-1) ?? 0) - (c.expenses.totals.at(-2) ?? 0))}</strong>
                </td>
              </tr>

              <tr style={{ borderTop: '3px double var(--ink)' }}>
                <td><strong>Net income or (loss)</strong></td>
                {c.net.map((v, i) => (
                  <td key={i} className="num">
                    <strong>{fmtMoney(v)}</strong>
                    {v < 0 && <div><Chip kind="warn">loss</Chip></div>}
                  </td>
                ))}
                <td className="num">
                  <strong>{fmtMoney((c.net.at(-1) ?? 0) - (c.net.at(-2) ?? 0))}</strong>
                </td>
              </tr>
            </tbody>
          </table>

          {c.income.lines.length === 0 && c.expenses.lines.length === 0 && (
            <Empty title="Nothing to compare yet">
              <p className="muted">Record some transactions and this fills in.</p>
            </Empty>
          )}
        </div>
      )}
    </>
  )
}
