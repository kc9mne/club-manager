import React, { useState } from 'react'
import { api, type Statement, type StatementLine, type StatementSection } from '../api.ts'
import { Chip, Drawer, ErrorBar, Notice, fmtDate, fmtMoney, useAsync } from '../components/ui.tsx'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

const monthName = (m: number): string => MONTHS[m] ?? ''

const lastDay = (year: number, month: number): string =>
  new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10)

function Section({ section, showYtd, onPick }: {
  section: StatementSection
  showYtd: boolean
  onPick: (l: StatementLine) => void
}) {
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
        <tr key={l.id} className="pickable" style={{ cursor: 'pointer' }}
            title="Show the transactions behind this figure"
            onClick={() => onPick(l)}>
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
  const [drill, setDrill] = useState<StatementLine | null>(null)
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
                <Section section={s.activities.income} showYtd onPick={setDrill} />
                <tr><td colSpan={5} style={{ height: 10, border: 0 }} /></tr>
                <Section section={s.activities.expenses} showYtd onPick={setDrill} />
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
                <Section section={s.balanceSheet.assets} showYtd={false} onPick={setDrill} />
                <tr><td colSpan={4} style={{ height: 10, border: 0 }} /></tr>
                {s.balanceSheet.liabilities.lines.length > 0 && (
                  <>
                    <Section section={s.balanceSheet.liabilities} showYtd={false} onPick={setDrill} />
                    <tr><td colSpan={4} style={{ height: 10, border: 0 }} /></tr>
                  </>
                )}
                <Section section={s.balanceSheet.equity} showYtd={false} onPick={setDrill} />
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
                           periodLabel={`January through ${monthName(month)} ${year}`} />

          {drill && (
            <AccountActivity line={drill} yearStart={s.yearStart} to={to}
                             onClose={() => setDrill(null)} />
          )}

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
  /** The month column on the profit and loss; the balance sheet has none. */
  month?: number | null
  dollar: boolean
  monthDollar?: boolean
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

/**
 * Type size that keeps a printed sheet on one page.
 *
 * Calibrated by rendering at paper size and measuring, not guessed: Letter
 * less half-inch margins leaves 960px at 96dpi, the title block takes about
 * 70 of it, and a row costs roughly 17px at 10pt down to 11px at 7pt. The
 * thresholds below sit a few rows inside what actually fitted.
 *
 * Shrinking the type rather than dropping rows is deliberate. The whole point
 * of listing every account is that she can read this against her own
 * paperwork line by line, and a page that quietly leaves lines out to fit
 * would cost her more than small print does.
 */
function fitToPage(rows: number): { fontSize: string; lineHeight: number } {
  if (rows <= 50) return { fontSize: '10pt', lineHeight: 1.25 }
  if (rows <= 56) return { fontSize: '9pt', lineHeight: 1.2 }
  if (rows <= 62) return { fontSize: '8.5pt', lineHeight: 1.15 }
  if (rows <= 68) return { fontSize: '8pt', lineHeight: 1.1 }
  if (rows <= 74) return { fontSize: '7.5pt', lineHeight: 1.1 }
  // Past here the chart of accounts is long enough that retiring the unused
  // ones is the real answer; this at least keeps it on one sheet.
  return { fontSize: '7pt', lineHeight: 1.05 }
}

const sheetMoney = (cents: number, dollar: boolean): string => {
  // Nothing at all in a column that is otherwise in use reads as a dash, not
  // as 0.00 -- her statements are written that way and it is easier to scan.
  const n = cents === 0
    ? '-'
    : Math.abs(cents / 100)
      .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const body = cents < 0 ? `(${n})` : n
  return dollar ? `$  ${body}` : body
}

function PrintBalanceSheet({ s, clubName }: { s: Statement; clubName: string }) {
  const asOf = new Date(`${s.to}T00:00:00`)
    .toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  const rows = balanceSheetRows(s.balanceSheet)
  const fit = fitToPage(rows.length)

  return (
    <div className="print-only qb-sheet">
      <div className="qb-title">
        <div className="club">{clubName}</div>
        <div className="what">Balance Sheet</div>
        <div className="when">As of {asOf}</div>
      </div>

      <table className="qb" style={fit}>
        <tbody>
          {rows.map((r) => (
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
 * One column, the year to date. No subtotal under each group -- the accounts
 * are listed, then one total for income and one for expenses.
 *
 * The part that matters is what sits at the bottom. Fundraising is kept out
 * of both totals and netted in a block of its own, so the statement answers a
 * question the combined figure hides: does the club cover its own running
 * costs, or is the fundraiser quietly paying for them? For 2025 the ordinary
 * side ran at a loss of $220.08 and the brat stand brought in $6,042.97.
 */
/**
 * Accounts that moved, plus whichever headings they sit under.
 *
 * Used only when the full chart will not fit on one page even at the smallest
 * type worth reading. Listing every account is what lets her read this against
 * her own paperwork, so it is given up reluctantly and said out loud on the
 * page rather than done quietly.
 */
function onlyWhatMoved(lines: StatementLine[]): StatementLine[] {
  const keep = new Set<number>()
  for (const l of lines) {
    if (l.isParent || (l.period === 0 && l.ytd === 0)) continue
    keep.add(l.id)
  }
  // A kept account needs the headings above it or it is indented under nothing.
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as StatementLine
    if (!keep.has(l.id)) continue
    for (let j = i - 1; j >= 0; j--) {
      const up = lines[j] as StatementLine
      if (up.depth < l.depth) {
        keep.add(up.id)
        if (up.depth === 0) break
      }
    }
  }
  return lines.filter((l) => keep.has(l.id))
}

function profitLossRows(s: Statement, compact = false): SheetRow[] {
  const rows: SheetRow[] = []
  // Each column opens with its own dollar sign and gets one again after every
  // ruled total, so a month that stays empty does not drag the sign down the
  // year-to-date column with it.
  let runMonth = true
  let runYtd = true
  const push = (r: Omit<SheetRow, 'dollar'> & { total?: boolean }): void => {
    const isTotal = r.total === true
    rows.push({ ...r, dollar: isTotal || runYtd, monthDollar: isTotal || runMonth })
    if (r.amount !== null) runYtd = isTotal
    if (r.month !== null && r.month !== undefined) runMonth = isTotal
  }
  const heading = (label: string, indent: number, bold = false): void => {
    rows.push({ key: label + indent, label, indent, amount: null, month: null,
                dollar: false, bold })
  }
  const blank = (key: string): void => {
    rows.push({ key, label: '', indent: 0, amount: null, month: null, dollar: false })
  }

  /** Everything flagged fundraising, which is shown on its own below. */
  const sum = (lines: StatementLine[], want: boolean): number => lines
    .filter((l) => l.depth === 0 && l.fundraising === want)
    .reduce((a, l) => a + l.ytd, 0)
  const sumMonth = (lines: StatementLine[], want: boolean): number => lines
    .filter((l) => l.depth === 0 && l.fundraising === want)
    .reduce((a, l) => a + l.period, 0)

  const ordinary = (sec: StatementSection, label: string, totalLabel: string,
                    prefix: string): { month: number; ytd: number } => {
    heading(label, 1, true)
    let skipping = false
    // The totals below are worked out from every line regardless, so dropping
    // the quiet ones from the page cannot change a figure.
    for (const l of (compact ? onlyWhatMoved(sec.lines) : sec.lines)) {
      // A flagged group takes its children with it.
      if (l.depth === 0) skipping = l.fundraising
      if (skipping) continue
      // A row that moved in neither column prints blank in both; one that did
      // shows a dash where the figure is zero, so the two columns stay legible
      // against each other.
      const quiet = l.isParent || (l.period === 0 && l.ytd === 0)
      push({ key: prefix + l.id, label: l.name, indent: 2 + l.depth,
             month: quiet ? null : l.period, amount: quiet ? null : l.ytd })
    }
    const total = { month: sumMonth(sec.lines, false), ytd: sum(sec.lines, false) }
    push({ key: prefix + 'total', label: totalLabel, indent: 1,
           month: total.month, amount: total.ytd, rule: 'single', total: true })
    return total
  }

  const income = ordinary(s.activities.income, 'Income', 'Total Income', 'i')
  blank('g1')
  const expense = ordinary(s.activities.expenses, 'Expenses', 'Total Expenses', 'e')
  blank('g2')
  push({ key: 'netord', label: 'Net Income', indent: 1,
         month: income.month - expense.month, amount: income.ytd - expense.ytd,
         total: true })

  const fundIn = { month: sumMonth(s.activities.income.lines, true),
                   ytd: sum(s.activities.income.lines, true) }
  const fundOut = { month: sumMonth(s.activities.expenses.lines, true),
                    ytd: sum(s.activities.expenses.lines, true) }
  if (fundIn.ytd !== 0 || fundOut.ytd !== 0 || fundIn.month !== 0 || fundOut.month !== 0) {
    blank('g3')
    heading('Special Events', 1)
    push({ key: 'sei', label: 'Income', indent: 2, month: fundIn.month, amount: fundIn.ytd })
    push({ key: 'sep', label: 'Purchases', indent: 2, month: fundOut.month, amount: fundOut.ytd })
    push({ key: 'set', label: 'Total Special Event', indent: 1,
           month: fundIn.month - fundOut.month, amount: fundIn.ytd - fundOut.ytd,
           rule: 'single', total: true })
  }

  // A change float still out at an event is club money sitting in a cash box.
  // It belongs on the balance sheet, not in either total here -- but saying so
  // beats leaving a treasurer to wonder why the bank looks light.
  const floatOut = s.balanceSheet.assets.lines
    .filter((l) => l.startupFunds)
    .reduce((a, l) => a + l.closing, 0)
  if (floatOut !== 0) {
    push({ key: 'float', label: 'Startup funds still out at an event', indent: 2,
           month: null, amount: floatOut })
  }

  blank('g4')
  push({ key: 'netall', label: 'Total Net Income', indent: 1,
         month: income.month - expense.month + fundIn.month - fundOut.month,
         amount: income.ytd - expense.ytd + fundIn.ytd - fundOut.ytd,
         rule: 'double', total: true })
  return rows
}

function PrintProfitLoss({ s, clubName, monthLabel, periodLabel }: {
  s: Statement
  clubName: string
  monthLabel: string
  periodLabel: string
}) {
  // Below about 85 rows the sheet still fits at type worth reading. Past that,
  // showing the lines that have figures beats showing every line too small to
  // read -- and the page says which it did.
  const full = profitLossRows(s)
  const compact = full.length > 80
  const rows = compact ? profitLossRows(s, true) : full
  const fit = fitToPage(rows.length)

  return (
    <div className="print-only qb-sheet">
      <div className="qb-title">
        <div className="club">{clubName}</div>
        <div className="what">Profit &amp; Loss</div>
        <div className="when">{periodLabel}</div>
      </div>

      <table className="qb" style={fit}>
        <thead>
          <tr className="qb-colhead">
            <th />
            <th className="num">{monthLabel}</th>
            <th className="num">Year to Date</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.rule ? `rule-${r.rule}` : (r.label === '' ? 'gap' : undefined)}>
              <td style={{ paddingLeft: r.indent * 18, fontWeight: r.bold ? 700 : 400 }}>
                {r.label}
              </td>
              <td className="num" style={{ fontWeight: r.bold ? 700 : 400 }}>
                {r.month === null || r.month === undefined
                  ? '' : sheetMoney(r.month, r.monthDollar === true)}
              </td>
              <td className="num" style={{ fontWeight: r.bold ? 700 : 400 }}>
                {r.amount === null ? '' : sheetMoney(r.amount, r.dollar)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {compact && (
        <p className="muted small" style={{ marginTop: 8 }}>
          Accounts with nothing in them are left off this page so it stays on one sheet.
          Retiring the ones this club does not use, under Setup &rsaquo; Accounts, brings them
          all back.
        </p>
      )}
    </div>
  )
}

/**
 * The transactions behind one figure on the statement.
 *
 * Seeing "Food Stand $30.00" and having no way to ask where it came from is
 * the moment a treasurer stops trusting a report. Clicking the line answers
 * it without leaving the page she is reading.
 */
function AccountActivity({ line, yearStart, to, onClose }: {
  line: StatementLine
  yearStart: string
  to: string
  onClose: () => void
}) {
  /**
   * The range that explains the figure she clicked.
   *
   * Clicking a row that reads $30 and being told nothing happened is worse
   * than no drill-down at all -- and that is what the month alone gives,
   * because the figure she is looking at is usually the year-to-date or the
   * closing one. Income and expenses run from the start of the financial
   * year; a balance sheet account is cumulative, so it runs from the
   * beginning.
   */
  const isPL = line.type === 'revenue' || line.type === 'expense'
  const from = isPL ? yearStart : undefined
  const rows = useAsync(() => api.register(line.id, { from, to }), [line.id, from, to])
  const data = rows.data ?? []
  const total = data.reduce((a, r) => a + (r.debit_cents - r.credit_cents), 0)
  // Income and equity sit the other way up: a credit is a plus.
  const sign = line.type === 'revenue' || line.type === 'liability' || line.type === 'net_assets'
    ? -1 : 1

  return (
    <Drawer title={line.name}
            subtitle={`${line.code} — ` + (isPL
              ? `the year so far, ${fmtDate(yearStart)} to ${fmtDate(to)}`
              : `everything up to ${fmtDate(to)}`)}
            onClose={onClose}
            footer={<button onClick={onClose}>Close</button>}>
      <ErrorBar error={rows.error} />

      {rows.loading ? (
        <p className="muted">Looking...</p>
      ) : data.length === 0 ? (
        <p className="muted">
          {line.isParent
            ? 'Nothing was posted to this heading directly — the figure is the total of the '
              + 'accounts beneath it. Click one of those to see its transactions.'
            : 'Nothing went through this account in these dates.'}
        </p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th style={{ width: 92 }}>Date</th>
                <th>Who / what</th>
                <th>Other side</th>
                <th className="num" style={{ width: 100 }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.line_id}>
                  <td className="nowrap small">{fmtDate(r.entry_date)}</td>
                  <td>
                    <strong>{r.payee || r.memo || '--'}</strong>
                    {r.payee && r.memo && r.memo.trim() !== r.payee.trim() && (
                      <div className="muted small">{r.memo}</div>
                    )}
                    {r.reference && <div className="muted small mono">{r.reference}</div>}
                  </td>
                  <td className="small muted">{r.other_accounts ?? '--'}</td>
                  <td className="num">
                    {fmtMoney(sign * (r.debit_cents - r.credit_cents))}
                  </td>
                </tr>
              ))}
              <tr style={{ borderTop: '2px solid var(--line)' }}>
                <td colSpan={3}><strong>{data.length} transaction{data.length === 1 ? '' : 's'}</strong></td>
                <td className="num"><strong>{fmtMoney(sign * total)}</strong></td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">
            Open the Money screen to change any of these.
          </p>
        </>
      )}
    </Drawer>
  )
}
