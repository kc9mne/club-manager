import React, { useState } from 'react'
import { api, type Statement, type StatementLine, type StatementSection } from '../api.ts'
import { Chip, ErrorBar, Notice, fmtMoney, useAsync } from '../components/ui.tsx'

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
      {section.lines
        // The payload now carries every account so the printed sheet can list
        // them all; on screen an account that never moved is still noise.
        .filter((l) => l.opening !== 0 || l.period !== 0 || l.closing !== 0 || l.ytd !== 0)
        .map((l: StatementLine) => (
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

  const stmt = useAsync(() => api.statement(from, to, true), [from, to])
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

      {/* No masthead on this page: each statement below carries its own
          centred title block, the way her own paperwork is headed. */}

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
          {/* Working view on screen; paper gets the printed version below. */}
          <div className="card no-print">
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

          {/* The working view: opening, movement and closing. Paper gets the
              one-column version below instead, in the layout her own
              statements come out in. */}
          <div className="card no-print">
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

          {/* Page 1 and page 2 of the printout, in her order. Anything else
              the app has to say follows on page 3. */}
          <PrintBalanceSheet s={s} clubName={clubName} />
          <PrintProfitLoss s={s} clubName={clubName}
                           monthLabel={monthName(month)}
                           yearLabel={`January through ${monthName(month)} ${year}`} />

          {nmi.data && nmi.data.totalCents > 0 && (
            <div className="card page-three">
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

/**
 * The balance sheet as she prints it.
 *
 * Her own statements come out of QuickBooks, and a treasurer checking the two
 * against each other reads straight down the page, line against line. The
 * screen version carries opening, movement and closing columns, which is what
 * you want while working; on paper that is three columns of noise beside the
 * one figure anyone is looking for. So paper gets this instead: one column,
 * her indentation, her wording, her rules.
 *
 * The rows are worked out as plain data before any of them are rendered.
 * Where the dollar sign goes depends on what came before it -- first figure of
 * a run, and every total -- and a React component cannot be relied on to run
 * its children in order while that is being tracked.
 */
interface SheetRow {
  key: string
  label: string
  indent: number
  /** null prints nothing at all, which is what an empty account should do. */
  amount: number | null
  /** The second figure column, used by the profit and loss. */
  second?: number | null
  /** Each column opens with its own dollar sign, so they are tracked apart. */
  dollarSecond?: boolean
  dollar: boolean
  rule?: 'single' | 'double'
  bold?: boolean
}

function balanceSheetRows(b: Statement['balanceSheet']): SheetRow[] {
  const rows: SheetRow[] = []
  // A dollar sign opens each run of figures and marks every total, the way a
  // ledger column is written.
  let runStart = true
  const push = (r: Omit<SheetRow, 'dollar'> & { total?: boolean }): void => {
    const isTotal = r.total === true
    rows.push({ ...r, dollar: isTotal || runStart })
    // A row that prints nothing has not opened the column, so the dollar sign
    // still belongs on whichever figure turns up first.
    if (r.amount !== null) runStart = isTotal
  }
  const heading = (label: string, indent: number, bold = false): void => {
    rows.push({ key: label + indent, label, indent, amount: null, dollar: false, bold })
  }

  /** The top-level groups of a section, each with the accounts beneath it. */
  const grouped = (lines: StatementLine[]): Array<{ head: StatementLine; kids: StatementLine[] }> => {
    const out: Array<{ head: StatementLine; kids: StatementLine[] }> = []
    for (const l of lines) {
      if (l.depth === 0) out.push({ head: l, kids: [] })
      else out[out.length - 1]?.kids.push(l)
    }
    return out
  }

  const section = (lines: StatementLine[], label: string, total: number, atIndent: number): void => {
    heading(label, atIndent)
    const groups = grouped(lines)
    for (const g of groups) {
      if (g.kids.length === 0) {
        push({ key: `a${g.head.id}`, label: g.head.name, indent: atIndent + 1,
               amount: g.head.closing || null })
        continue
      }
      heading(g.head.name, atIndent + 1)
      for (const k of g.kids) {
        push({ key: `a${k.id}`, label: k.name, indent: atIndent + 1 + k.depth,
               // An account holding nothing prints blank, not 0.00.
               amount: k.isParent ? null : (k.closing || null) })
      }
      push({ key: `t${g.head.id}`, label: `Total ${g.head.name}`, indent: atIndent + 1,
             amount: g.head.closing, rule: 'single', total: true })
    }
    // Only worth a combined line when there was more than one group to combine.
    if (groups.length > 1) {
      push({ key: `tot${label}`, label: `Total ${label}`, indent: atIndent,
             amount: total, rule: 'single', total: true })
    }
  }

  heading('ASSETS', 0, true)
  section(b.assets.lines, 'Current Assets', b.totalAssets, 1)
  push({ key: 'TA', label: 'TOTAL ASSETS', indent: 0, amount: b.totalAssets,
         rule: 'double', bold: true, total: true })

  rows.push({ key: 'gap', label: '', indent: 0, amount: null, dollar: false })
  runStart = true

  heading('LIABILITIES & EQUITY', 0, true)
  if (b.liabilities.lines.length > 0) {
    section(b.liabilities.lines, 'Liabilities', b.liabilities.total.closing, 1)
  }

  heading('Equity', 1)
  for (const l of b.equity.lines) {
    // Equity accounts holding nothing are left off: the two lines that matter
    // here -- what earlier years left behind, and what this year made -- are
    // worked out below, and the chart usually carries an empty account of the
    // same name that would otherwise print twice.
    if (l.closing === 0) continue
    push({ key: `e${l.id}`, label: l.name, indent: 2 + l.depth,
           amount: l.isParent ? null : l.closing })
  }
  if (b.retainedEarnings !== 0) {
    push({ key: 'une', label: 'Unrestricted Net Assets', indent: 2, amount: b.retainedEarnings })
  }
  push({ key: 'ni', label: 'Net Income', indent: 2, amount: b.netIncome.ytd })
  push({ key: 'te', label: 'Total Equity', indent: 1, rule: 'single', total: true,
         amount: b.equity.total.closing + b.retainedEarnings + b.netIncome.ytd })
  push({ key: 'TLE', label: 'TOTAL LIABILITIES & EQUITY', indent: 0,
         amount: b.totalLiabilitiesAndEquity, rule: 'double', bold: true, total: true })

  return rows
}

const sheetMoney = (cents: number, dollar: boolean): string => {
  const n = Math.abs(cents / 100)
    .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const body = cents < 0 ? `(${n})` : n
  return dollar ? `$  ${body}` : body
}

function PrintBalanceSheet({ s, clubName }: { s: Statement; clubName: string }) {
  const asOf = new Date(`${s.to}T00:00:00`)
    .toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })

  return (
    <div className="print-only qb-sheet">
      <div className="qb-title">
        <div className="club">{clubName}</div>
        <div className="what">Balance Sheet</div>
        <div className="when">As of {asOf}</div>
      </div>

      <table className="qb">
        <tbody>
          {balanceSheetRows(s.balanceSheet).map((r) => (
            <tr key={r.key} className={r.rule ? `rule-${r.rule}` : (r.key === 'gap' ? 'gap' : undefined)}>
              <td style={{ paddingLeft: r.indent * 18, fontWeight: r.bold ? 700 : 400 }}>
                {r.label}
              </td>
              <td className="num" style={{ fontWeight: r.bold ? 700 : 400 }}>
                {r.amount === null ? '' : sheetMoney(r.amount, r.dollar)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The profit and loss as she prints it: page two of her report.
 *
 * Two figure columns, the month and the year to date, and every account in
 * the chart whether or not anything went through it. Listing the empty ones
 * looks wasteful until you watch a treasurer check a statement -- she reads
 * down both copies together, and a line that is missing on one side costs
 * more time than twenty blank rows.
 */
function profitLossRows(s: Statement, monthLabel: string): SheetRow[] {
  const rows: SheetRow[] = []
  // The two columns fill up independently -- a month with nothing in it leaves
  // its column blank while the year-to-date column runs on -- so each carries
  // its own dollar sign on the first figure to appear in it.
  let runStart = true
  let runStartSecond = true
  const push = (r: Omit<SheetRow, 'dollar'> & { total?: boolean }): void => {
    const isTotal = r.total === true
    rows.push({ ...r, dollar: isTotal || runStart, dollarSecond: isTotal || runStartSecond })
    if (r.amount !== null) runStart = isTotal
    if (r.second !== null && r.second !== undefined) runStartSecond = isTotal
  }
  const heading = (label: string, indent: number, bold = false): void => {
    rows.push({ key: label + indent, label, indent, amount: null, second: null,
                dollar: false, bold })
  }
  const grouped = (lines: StatementLine[]): Array<{ head: StatementLine; kids: StatementLine[] }> => {
    const out: Array<{ head: StatementLine; kids: StatementLine[] }> = []
    for (const l of lines) {
      if (l.depth === 0) out.push({ head: l, kids: [] })
      else out[out.length - 1]?.kids.push(l)
    }
    return out
  }

  const section = (sec: StatementSection, heading1: string, totalLabel: string,
                   prefix: string): void => {
    heading(heading1, 1, true)
    for (const g of grouped(sec.lines)) {
      if (g.kids.length === 0) {
        // A standalone account: its own figure, no subtotal to follow.
        push({ key: prefix + g.head.id, label: g.head.name, indent: 2,
               amount: g.head.period || null, second: g.head.ytd || null })
        continue
      }
      // A group heading carries no figure of its own; the subtotal comes
      // after its accounts, which is where she reads it.
      heading(g.head.name, 2)
      for (const k of g.kids) {
        push({ key: prefix + k.id, label: k.name, indent: 2 + k.depth,
               amount: k.isParent ? null : (k.period || null),
               second: k.isParent ? null : (k.ytd || null) })
      }
      // A group that nothing went through all year needs no subtotal; the
      // accounts are listed so she can see they exist, and that is enough.
      if (g.head.period !== 0 || g.head.ytd !== 0) {
        push({ key: prefix + 't' + g.head.id, label: `Total ${g.head.name}`, indent: 2,
               amount: g.head.period, second: g.head.ytd, rule: 'single', total: true })
      }
    }
    push({ key: prefix + 'total', label: totalLabel, indent: 1,
           amount: sec.total.period, second: sec.total.ytd, rule: 'single', total: true })
  }

  section(s.activities.income, 'Income', 'Total Income', 'i')
  rows.push({ key: 'pgap', label: '', indent: 0, amount: null, second: null, dollar: false })
  runStart = true
  runStartSecond = true
  section(s.activities.expenses, 'Expenses', 'Total Expense', 'e')
  push({ key: 'net', label: 'Net Income or (Loss)', indent: 1,
         amount: s.activities.net.period, second: s.activities.net.ytd,
         rule: 'double', bold: true, total: true })
  void monthLabel
  return rows
}

function PrintProfitLoss({ s, clubName, monthLabel, yearLabel }: {
  s: Statement
  clubName: string
  monthLabel: string
  yearLabel: string
}) {
  return (
    <div className="print-only qb-sheet">
      <div className="qb-title">
        <div className="club">{clubName}</div>
        <div className="what">Profit &amp; Loss</div>
        <div className="when">{yearLabel}</div>
      </div>

      <table className="qb">
        <thead>
          <tr className="qb-colhead">
            <th />
            <th className="num">{monthLabel}</th>
            <th className="num">Year to Date</th>
          </tr>
        </thead>
        <tbody>
          {profitLossRows(s, monthLabel).map((r) => (
            <tr key={r.key} className={r.rule ? `rule-${r.rule}` : (r.key === 'pgap' ? 'gap' : undefined)}>
              <td style={{ paddingLeft: r.indent * 18, fontWeight: r.bold ? 700 : 400 }}>
                {r.label}
              </td>
              <td className="num" style={{ fontWeight: r.bold ? 700 : 400 }}>
                {r.amount === null ? '' : sheetMoney(r.amount, r.dollar)}
              </td>
              <td className="num" style={{ fontWeight: r.bold ? 700 : 400 }}>
                {r.second === null || r.second === undefined
                  ? '' : sheetMoney(r.second, r.dollarSecond === true)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
