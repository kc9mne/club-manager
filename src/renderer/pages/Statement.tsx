import React, { useState } from 'react'
import { api, type StatementLine, type StatementSection } from '../api.ts'
import { Chip, ErrorBar, Notice, fmtDateTime, fmtMoney, useAsync } from '../components/ui.tsx'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

const monthName = (m: number): string => MONTHS[m] ?? ''

const lastDay = (year: number, month: number): string =>
  new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10)

function Section({ section, showYtd }: { section: StatementSection; showYtd: boolean }) {
  if (section.lines.length === 0) {
    return (
      <>
        <tr><th colSpan={showYtd ? 5 : 4} style={{ position: 'static' }}>{section.title}</th></tr>
        <tr><td colSpan={showYtd ? 5 : 4} className="muted small">Nothing recorded.</td></tr>
      </>
    )
  }
  return (
    <>
      <tr><th colSpan={showYtd ? 5 : 4} style={{ position: 'static' }}>{section.title}</th></tr>
      {section.lines.map((l: StatementLine) => (
        <tr key={l.id}>
          <td style={{ paddingLeft: 10 + l.depth * 20, fontWeight: l.isParent ? 600 : 400 }}>
            <span className="muted mono small">{l.code}</span>&nbsp; {l.name}
          </td>
          <td className="num">{fmtMoney(l.opening)}</td>
          <td className="num">{l.period === 0 ? '--' : fmtMoney(l.period)}</td>
          <td className="num" style={{ fontWeight: l.isParent ? 600 : 400 }}>{fmtMoney(l.closing)}</td>
          {showYtd && <td className="num">{fmtMoney(l.ytd)}</td>}
        </tr>
      ))}
      <tr style={{ borderTop: '2px solid var(--line)' }}>
        <td><strong>Total {section.title}</strong></td>
        <td className="num"><strong>{fmtMoney(section.total.opening)}</strong></td>
        <td className="num"><strong>{fmtMoney(section.total.period)}</strong></td>
        <td className="num"><strong>{fmtMoney(section.total.closing)}</strong></td>
        {showYtd && <td className="num"><strong>{fmtMoney(section.total.ytd)}</strong></td>}
      </tr>
    </>
  )
}

export default function Statement() {
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [month, setMonth] = useState(now.getMonth())

  const from = `${year}-${String(month + 1).padStart(2, '0')}-01`
  const to = lastDay(year, month)

  const settings = useAsync(() => api.getSettings(), [])
  const clubName = settings.data?.['club_name'] || 'Club'
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const savePdf = async () => {
    setSaving(true)
    setSaved(null)
    try {
      const safe = `${clubName} statement ${year}-${String(month + 1).padStart(2, '0')}`
        .replace(/[\/:*?"<>|]/g, '-')
      const r = await window.bfm.savePdf({
        suggestedName: `${safe}.pdf`,
        title: `${clubName} - ${monthName(month)} ${year}`
      })
      if (r) setSaved(r.path)
    } finally {
      setSaving(false)
    }
  }

  const stmt = useAsync(() => api.statement(from, to), [from, to])
  const nmi = useAsync(() => api.nonMemberIncome(year), [year])
  const health = useAsync(() => api.ledgerHealth(), [from, to])

  const s = stmt.data

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Monthly statement</h1>
          <p className="lede">
            Where the club stood at the end of {monthName(month)} {year}, what moved during the month,
            and the year so far.
          </p>
        </div>
        <div className="row">
          <button className="btn-primary" disabled={saving} onClick={() => void savePdf()}>
            {saving ? 'Making the PDF...' : 'Save as PDF'}
          </button>
          <button onClick={() => window.print()}>Print</button>
        </div>
      </div>

      {/* only rendered on paper and in the PDF */}
      <div className="print-only print-head">
        <div className="club">{clubName}</div>
        <div className="what">Monthly statement &mdash; {monthName(month)} {year}</div>
        <div className="when">
          Covering {from} to {to}. Prepared {fmtDateTime(new Date().toISOString())}.
        </div>
      </div>

      {saved && (
        <Notice kind="ok" title="PDF saved">
          <span className="mono small">{saved}</span>{' '}
          <button className="btn-link" onClick={() => void window.bfm.openPath(saved)}>Open it</button>
        </Notice>
      )}

      <ErrorBar error={stmt.error} />

      {health.data && !health.data.balanced && (
        <Notice kind="bad" title="The books do not balance">
          Total debits are {fmtMoney(health.data.totalDebit)} against credits of{' '}
          {fmtMoney(health.data.totalCredit)}. {health.data.unbalanced.length} transaction
          {health.data.unbalanced.length === 1 ? '' : 's'} are out of balance. Do not rely on this
          statement until that is sorted out.
        </Notice>
      )}

      <div className="card card-tight">
        <div className="row">
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))} style={{ width: 150 }}>
            {MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
          </select>
          <input type="number" value={year} onChange={(e) => setYear(Number(e.target.value))}
                 style={{ width: 100 }} />
          <div className="spacer" />
          {s && (
            s.balanceSheet.balances
              ? <Chip kind="ok">balance sheet balances</Chip>
              : <Chip kind="bad">out of balance</Chip>
          )}
        </div>
      </div>

      {stmt.loading && <p className="muted">Working it out...</p>}

      {s && (
        <>
          <div className="card">
            <h2>Statement of Activities</h2>
            <p className="muted small">What the club earned and spent. Often called a Profit &amp; Loss.</p>
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num" style={{ width: 110 }}>Opening</th>
                  <th className="num" style={{ width: 110 }}>{monthName(month).slice(0, 3)}</th>
                  <th className="num" style={{ width: 110 }}>Closing</th>
                  <th className="num" style={{ width: 110 }}>Year to date</th>
                </tr>
              </thead>
              <tbody>
                <Section section={s.activities.income} showYtd />
                <tr><td colSpan={5} style={{ height: 10, border: 0 }} /></tr>
                <Section section={s.activities.expenses} showYtd />
                <tr style={{ borderTop: '3px double var(--ink)' }}>
                  <td><strong>Net income or (loss)</strong></td>
                  <td className="num"><strong>{fmtMoney(s.activities.net.opening)}</strong></td>
                  <td className="num"><strong>{fmtMoney(s.activities.net.period)}</strong></td>
                  <td className="num"><strong>{fmtMoney(s.activities.net.closing)}</strong></td>
                  <td className="num"><strong>{fmtMoney(s.activities.net.ytd)}</strong></td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="card">
            <h2>Balance Sheet</h2>
            <p className="muted small">What the club holds and what it owes, as at {to}.</p>
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num" style={{ width: 110 }}>Opening</th>
                  <th className="num" style={{ width: 110 }}>{monthName(month).slice(0, 3)}</th>
                  <th className="num" style={{ width: 110 }}>Closing</th>
                </tr>
              </thead>
              <tbody>
                <Section section={s.balanceSheet.assets} showYtd={false} />
                <tr><td colSpan={4} style={{ height: 10, border: 0 }} /></tr>
                {s.balanceSheet.liabilities.lines.length > 0 && (
                  <>
                    <Section section={s.balanceSheet.liabilities} showYtd={false} />
                    <tr><td colSpan={4} style={{ height: 10, border: 0 }} /></tr>
                  </>
                )}
                <Section section={s.balanceSheet.equity} showYtd={false} />
                {s.balanceSheet.retainedEarnings !== 0 && (
                  <tr>
                    <td style={{ paddingLeft: 10 }}>
                      Surplus carried in from earlier years
                      <div className="muted small">
                        Prior years' net income, which belongs in equity.
                      </div>
                    </td>
                    <td className="num">{fmtMoney(s.balanceSheet.retainedEarnings)}</td>
                    <td className="num">--</td>
                    <td className="num">{fmtMoney(s.balanceSheet.retainedEarnings)}</td>
                  </tr>
                )}
                <tr>
                  <td style={{ paddingLeft: 10 }}>Net income for the year</td>
                  <td className="num">--</td>
                  <td className="num">{fmtMoney(s.balanceSheet.netIncome.period)}</td>
                  <td className="num">{fmtMoney(s.balanceSheet.netIncome.ytd)}</td>
                </tr>
                <tr style={{ borderTop: '3px double var(--ink)' }}>
                  <td><strong>Total liabilities &amp; equity</strong></td>
                  <td className="num" />
                  <td className="num" />
                  <td className="num"><strong>{fmtMoney(s.balanceSheet.totalLiabilitiesAndEquity)}</strong></td>
                </tr>
                <tr>
                  <td><strong>Total assets</strong></td>
                  <td className="num" />
                  <td className="num" />
                  <td className="num"><strong>{fmtMoney(s.balanceSheet.totalAssets)}</strong></td>
                </tr>
              </tbody>
            </table>

            {!s.balanceSheet.balances && (
              <Notice kind="bad" title="These two totals should be identical">
                They differ by{' '}
                {fmtMoney(Math.abs(s.balanceSheet.totalAssets - s.balanceSheet.totalLiabilitiesAndEquity))}.
                That points at a transaction entered against the wrong kind of account.
              </Notice>
            )}
          </div>

          {nmi.data && nmi.data.totalCents > 0 && (
            <div className="card">
              <h2>Where {year} income came from</h2>
              <p className="muted small">
                A 501(c)(7) social club risks its tax exemption once more than about 35% of its
                income comes from non-members. This is that number.
              </p>

              <div className="grid grid-3" style={{ marginBottom: 12 }}>
                <div className="stat">
                  <span className="k">From members</span>
                  <span className="n">{fmtMoney(nmi.data.memberCents)}</span>
                </div>
                <div className="stat">
                  <span className="k">From non-members</span>
                  <span className="n">{nmi.data.nonMemberPercent.toFixed(1)}%</span>
                  <span className="sub">{fmtMoney(nmi.data.nonMemberCents)}</span>
                </div>
                <div className="stat">
                  <span className="k">Not yet marked</span>
                  <span className="n">{fmtMoney(nmi.data.untaggedCents)}</span>
                  <span className="sub">could fall either way</span>
                </div>
              </div>

              {nmi.data.overThreshold && (
                <Notice kind="bad" title="Non-member income is over 35%">
                  Worth raising with whoever handles the club's filings.
                </Notice>
              )}
              {!nmi.data.overThreshold && nmi.data.untaggedCents > 0 && (
                <Notice kind="warn" title="Some income is not marked member or non-member">
                  {fmtMoney(nmi.data.untaggedCents)} has not been marked either way, so this
                  percentage could be understated. Mark it on the Money screen.
                </Notice>
              )}

              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="num">Member</th>
                    <th className="num">Non-member</th>
                    <th className="num">Not marked</th>
                  </tr>
                </thead>
                <tbody>
                  {nmi.data.byAccount.map((a) => (
                    <tr key={a.code}>
                      <td><span className="muted mono small">{a.code}</span>&nbsp; {a.name}</td>
                      <td className="num">{a.member ? fmtMoney(a.member) : '--'}</td>
                      <td className="num">{a.nonMember ? fmtMoney(a.nonMember) : '--'}</td>
                      <td className="num">{a.untagged ? fmtMoney(a.untagged) : '--'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  )
}
