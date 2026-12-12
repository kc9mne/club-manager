import type { DB } from './db/connection.ts'
import { type Account, type AccountType, accountTotals, listAccounts, signedBalance } from './ledger.ts'

/**
 * The club's monthly statement: a Balance Sheet and a Statement of Activities
 * (Profit & Loss) with opening balance, the month's movement, and the closing
 * balance -- the same three-column shape treasurers already keep by hand, and
 * with the account subtotals they report against.
 */

export interface StatementLine {
  id: number
  parent_id: number | null
  depth: number
  code: string
  name: string
  type: AccountType
  isParent: boolean
  /** A real bank or cash account, which belongs on a balance sheet regardless. */
  isBank: boolean
  /** Shown apart from ordinary running; inherited from the group above. */
  fundraising: boolean
  /** A change float out at an event: club money, neither income nor expense. */
  startupFunds: boolean
  opening: number
  periodDebit: number
  periodCredit: number
  period: number
  closing: number
  ytd: number
}

export interface StatementSection {
  title: string
  lines: StatementLine[]
  total: { opening: number; period: number; closing: number; ytd: number }
}

export interface Statement {
  from: string
  to: string
  yearStart: string
  balanceSheet: {
    assets: StatementSection
    liabilities: StatementSection
    equity: StatementSection
    netIncome: { period: number; ytd: number }
    /** Net income from every year before this one, which belongs in equity. */
    retainedEarnings: number
    totalAssets: number
    totalLiabilitiesAndEquity: number
    balances: boolean
  }
  activities: {
    income: StatementSection
    expenses: StatementSection
    net: { opening: number; period: number; closing: number; ytd: number }
  }
}

/**
 * The first day of the financial year containing `date`.
 *
 * With a start month of 4, a date in March 2027 belongs to the year that began
 * in April 2026. Getting this wrong silently reports a club's year-to-date
 * figures against the wrong twelve months, which is the kind of error nobody
 * notices until an audit.
 */
export function fiscalYearStart(date: string, startMonth = 1): string {
  const m = Math.min(12, Math.max(1, Math.round(startMonth)))
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const startYear = month >= m ? year : year - 1
  return `${startYear}-${String(m).padStart(2, '0')}-01`
}

/** The last day of the financial year that began on `start`. */
export function fiscalYearEnd(start: string): string {
  const d = new Date(`${start}T00:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() + 1)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** The label a club uses for that year -- the calendar year it starts in. */
export function fiscalYearLabel(start: string): string {
  return start.slice(0, 4)
}

const dayBefore = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** Builds the account forest in report order. */
function forest(accounts: Account[]): Map<number | null, Account[]> {
  const byParent = new Map<number | null, Account[]>()
  for (const a of accounts) {
    const key = a.parent_id ?? null
    const list = byParent.get(key) ?? []
    list.push(a)
    byParent.set(key, list)
  }
  for (const list of byParent.values()) {
    list.sort((x, y) => x.sort_order - y.sort_order || x.code.localeCompare(y.code))
  }
  return byParent
}

interface Totals { debit: number; credit: number }
const zero = (): Totals => ({ debit: 0, credit: 0 })

/**
 * Walks a section of the tree, emitting a line per account. A parent's figures
 * include everything beneath it, which is what makes the subtotals tie out.
 */
function buildSection(
  title: string,
  roots: Account[],
  byParent: Map<number | null, Account[]>,
  opening: Map<number, Totals>,
  period: Map<number, Totals>,
  ytd: Map<number, Totals>,
  /** Keep accounts that never moved, for a printed sheet that lists them all. */
  includeEmpty = false
): StatementSection {
  const lines: StatementLine[] = []

  const visit = (a: Account, depth: number, inherited = false): { o: number; p: number; y: number; pd: number; pc: number } => {
    const kids = byParent.get(a.id) ?? []
    const own = {
      o: opening.get(a.id) ?? zero(),
      p: period.get(a.id) ?? zero(),
      y: ytd.get(a.id) ?? zero()
    }

    let o = signedBalance(a.type, own.o.debit, own.o.credit)
    let p = signedBalance(a.type, own.p.debit, own.p.credit)
    let y = signedBalance(a.type, own.y.debit, own.y.credit)
    let pd = own.p.debit
    let pc = own.p.credit

    const line: StatementLine = {
      id: a.id,
      parent_id: a.parent_id,
      depth,
      code: a.code,
      name: a.name,
      type: a.type,
      isParent: kids.length > 0,
      isBank: a.is_bank === 1,
      fundraising: inherited || a.fundraising === 1,
      startupFunds: a.startup_funds === 1,
      opening: 0, periodDebit: 0, periodCredit: 0, period: 0, closing: 0, ytd: 0
    }
    lines.push(line)

    for (const kid of kids) {
      const r = visit(kid, depth + 1, inherited || a.fundraising === 1)
      o += r.o; p += r.p; y += r.y; pd += r.pd; pc += r.pc
    }

    line.opening = o
    line.period = p
    line.periodDebit = pd
    line.periodCredit = pc
    line.closing = o + p
    line.ytd = y
    return { o, p, y, pd, pc }
  }

  const total = { opening: 0, period: 0, closing: 0, ytd: 0 }
  for (const root of roots) {
    const r = visit(root, 0)
    total.opening += r.o
    total.period += r.p
    total.ytd += r.y
  }
  total.closing = total.opening + total.period

  // Accounts that never moved and hold no balance are noise on a statement.
  // A bank or cash account is the exception: a club's balance sheet lists
  // every account it holds, because "the petty cash tin is empty" is itself
  // worth saying, and a treasurer comparing against her own statement will
  // notice a line that has gone missing.
  const kept = new Set(
    lines.filter((l) => includeEmpty || l.isBank || l.opening !== 0 || l.period !== 0
      || l.closing !== 0 || l.ytd !== 0).map((l) => l.id)
  )
  // Keep the parents of anything kept, or a child outlives its heading.
  const byId = new Map(lines.map((l) => [l.id, l]))
  for (const l of lines) {
    if (!kept.has(l.id)) continue
    let p = l.parent_id
    while (p !== null && !kept.has(p)) {
      kept.add(p)
      p = byId.get(p)?.parent_id ?? null
    }
  }
  const keep = lines.filter((l) => kept.has(l.id))
  return { title, lines: keep.length > 0 ? keep : [], total }
}

export function buildStatement(
  db: DB, from: string, to: string, fiscalStartMonth = 1, includeEmpty = false
): Statement {
  const yearStart = fiscalYearStart(to, fiscalStartMonth)

  const accounts = listAccounts(db, { includeInactive: true })
  const byParent = forest(accounts)
  const period = accountTotals(db, { from, to })
  const ytd = accountTotals(db, { from: yearStart, to })

  // Balance sheet accounts carry forward for ever, so their opening balance is
  // everything up to the day before the period.
  const openingCumulative = accountTotals(db, { to: dayBefore(from) })
  // Income and expense start again each year. Using the cumulative figure here
  // would roll prior years into this year's Profit & Loss.
  const openingThisYear = accountTotals(db, { from: yearStart, to: dayBefore(from) })

  const rootsOf = (type: AccountType): Account[] =>
    (byParent.get(null) ?? []).filter((a) => a.type === type)

  const assets = buildSection('Assets', rootsOf('asset'), byParent, openingCumulative, period, ytd, includeEmpty)
  const liabilities = buildSection('Liabilities', rootsOf('liability'), byParent, openingCumulative, period, ytd, includeEmpty)
  const equity = buildSection('Equity', rootsOf('net_assets'), byParent, openingCumulative, period, ytd, includeEmpty)
  const income = buildSection('Income', rootsOf('revenue'), byParent, openingThisYear, period, ytd, includeEmpty)
  const expenses = buildSection('Expenses', rootsOf('expense'), byParent, openingThisYear, period, ytd, includeEmpty)

  // Prior years' surplus has to land in equity. Without a formal year-end
  // closing entry it is not in any equity account, so it is computed here --
  // otherwise the balance sheet stops balancing the moment a club has more
  // than one year of history.
  const priorPL = accountTotals(db, { to: dayBefore(yearStart) })
  let retainedEarnings = 0
  for (const a of accounts) {
    if (a.type !== 'revenue' && a.type !== 'expense') continue
    const t = priorPL.get(a.id)
    if (!t) continue
    const amount = signedBalance(a.type, t.debit, t.credit)
    retainedEarnings += a.type === 'revenue' ? amount : -amount
  }

  const net = {
    opening: income.total.opening - expenses.total.opening,
    period: income.total.period - expenses.total.period,
    closing: income.total.closing - expenses.total.closing,
    ytd: income.total.ytd - expenses.total.ytd
  }

  // Equity on the balance sheet has to carry the year's result, or assets will
  // not equal liabilities plus equity.
  const totalAssets = assets.total.closing
  const totalLiabilitiesAndEquity =
    liabilities.total.closing + equity.total.closing + retainedEarnings + net.closing

  return {
    from,
    to,
    yearStart,
    balanceSheet: {
      assets,
      liabilities,
      equity,
      netIncome: { period: net.period, ytd: net.ytd },
      retainedEarnings,
      totalAssets,
      totalLiabilitiesAndEquity,
      balances: totalAssets === totalLiabilitiesAndEquity
    },
    activities: { income, expenses, net }
  }
}

// --------------------------------------------------------------- 35/15 test
export interface NonMemberIncome {
  from: string
  to: string
  memberCents: number
  nonMemberCents: number
  untaggedCents: number
  totalCents: number
  nonMemberPercent: number
  overThreshold: boolean
  byAccount: Array<{ code: string; name: string; member: number; nonMember: number; untagged: number }>
}

/**
 * How much income came from non-members. A 501(c)(7) risks its exemption past
 * roughly 35% of gross receipts from outside sources, so this is a number the
 * club wants to watch during the year rather than discover after it.
 *
 * Untagged income is reported separately instead of being assumed to be member
 * income -- quietly rounding in the club's favour would defeat the point.
 */
export function nonMemberIncome(db: DB, from: string, to: string): NonMemberIncome {
  const rows = db.prepare(
    `SELECT a.code, a.name,
            COALESCE(SUM(CASE WHEN jl.member_scope = 'member'
                              THEN jl.credit_cents - jl.debit_cents END), 0) AS member,
            COALESCE(SUM(CASE WHEN jl.member_scope = 'nonmember'
                              THEN jl.credit_cents - jl.debit_cents END), 0) AS nonMember,
            COALESCE(SUM(CASE WHEN jl.member_scope = 'n/a'
                              THEN jl.credit_cents - jl.debit_cents END), 0) AS untagged
       FROM journal_line jl
       JOIN journal_entry je ON je.id = jl.entry_id
       JOIN account a ON a.id = jl.account_id
      WHERE je.deleted_at IS NULL AND a.type = 'revenue'
        AND je.entry_date >= ? AND je.entry_date <= ?
      GROUP BY a.id
     HAVING member <> 0 OR nonMember <> 0 OR untagged <> 0
      ORDER BY a.sort_order, a.code`
  ).all(from, to) as Array<{ code: string; name: string; member: number; nonMember: number; untagged: number }>

  const memberCents = rows.reduce((a, r) => a + r.member, 0)
  const nonMemberCents = rows.reduce((a, r) => a + r.nonMember, 0)
  const untaggedCents = rows.reduce((a, r) => a + r.untagged, 0)
  const totalCents = memberCents + nonMemberCents + untaggedCents

  return {
    from,
    to,
    memberCents,
    nonMemberCents,
    untaggedCents,
    totalCents,
    nonMemberPercent: totalCents === 0 ? 0 : (nonMemberCents / totalCents) * 100,
    overThreshold: totalCents > 0 && nonMemberCents / totalCents > 0.35,
    byAccount: rows
  }
}

// ------------------------------------------------------- year over year
export interface YearWindow { label: string; from: string; to: string }

export interface ComparisonLine {
  id: number
  depth: number
  code: string
  name: string
  type: AccountType
  isParent: boolean
  /** One figure per year window, oldest first. */
  amounts: number[]
  /** Newest year against the one before it. */
  change: number
  changePercent: number | null
}

export interface ComparisonSection {
  title: string
  lines: ComparisonLine[]
  totals: number[]
}

export interface MonthPoint {
  month: number
  label: string
  /** Net for that month, one per year window. */
  net: number[]
  income: number[]
  expense: number[]
}

export interface Comparison {
  years: YearWindow[]
  income: ComparisonSection
  expenses: ComparisonSection
  net: number[]
  monthly: MonthPoint[]
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

function previousYearStart(start: string): string {
  const d = new Date(`${start}T00:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * The same accounts walked across any set of windows, one figure per window.
 *
 * Shared by the year-on-year page and the three-month one: a quarter and a
 * year differ only in where the window edges fall, and having one tree-walk
 * means a subtotal cannot tie out on one page and not the other.
 */
function sectionAcross(
  title: string,
  type: AccountType,
  byParent: Map<number | null, Account[]>,
  totalsPerWindow: Array<Map<number, Totals>>
): ComparisonSection {
  const lines: ComparisonLine[] = []

  const visit = (a: Account, depth: number): number[] => {
    const kids = byParent.get(a.id) ?? []
    const own = totalsPerWindow.map((t) => {
      const v = t.get(a.id)
      return v ? signedBalance(a.type, v.debit, v.credit) : 0
    })

    const line: ComparisonLine = {
      id: a.id, depth, code: a.code, name: a.name, type: a.type,
      isParent: kids.length > 0, amounts: own.slice(), change: 0, changePercent: null
    }
    lines.push(line)

    const summed = own.slice()
    for (const kid of kids) {
      const kidAmounts = visit(kid, depth + 1)
      kidAmounts.forEach((v, i) => { summed[i] = (summed[i] ?? 0) + v })
    }

    line.amounts = summed
    const latest = summed.at(-1) ?? 0
    const prior = summed.length > 1 ? (summed.at(-2) ?? 0) : 0
    line.change = latest - prior
    line.changePercent = prior === 0 ? null : ((latest - prior) / Math.abs(prior)) * 100
    return summed
  }

  const totals = new Array(totalsPerWindow.length).fill(0) as number[]
  for (const root of (byParent.get(null) ?? []).filter((a) => a.type === type)) {
    visit(root, 0).forEach((v, i) => { totals[i] = (totals[i] ?? 0) + v })
  }

  return { title, lines: lines.filter((l) => l.amounts.some((v) => v !== 0)), totals }
}

/**
 * The same accounts side by side across several financial years.
 *
 * Only years that actually contain something are returned -- a club in its
 * first year should see one column, not two empty ones implying it lost
 * everything.
 */
export function buildComparison(
  db: DB, anchor: string, fiscalStartMonth = 1, wanted = 3
): Comparison {
  const windows: YearWindow[] = []
  let start = fiscalYearStart(anchor, fiscalStartMonth)
  for (let i = 0; i < Math.max(1, wanted); i++) {
    windows.unshift({ label: fiscalYearLabel(start), from: start, to: fiscalYearEnd(start) })
    start = previousYearStart(start)
  }

  const hasActivity = (w: YearWindow): boolean =>
    (db.prepare(
      `SELECT COUNT(*) c FROM journal_entry
        WHERE deleted_at IS NULL AND entry_date >= ? AND entry_date <= ?`
    ).get(w.from, w.to) as { c: number }).c > 0

  // keep the newest window even when empty, so the page is never blank
  const years = windows.filter((w, i) => i === windows.length - 1 || hasActivity(w))

  const accounts = listAccounts(db, { includeInactive: true })
  const byParent = forest(accounts)
  const totalsPerYear = years.map((w) => accountTotals(db, { from: w.from, to: w.to }))

  const section = (title: string, type: AccountType): ComparisonSection =>
    sectionAcross(title, type, byParent, totalsPerYear)

  const income = section('Income', 'revenue')
  const expenses = section('Expenses', 'expense')
  const net = income.totals.map((v, i) => v - (expenses.totals[i] ?? 0))

  // month-by-month, lined up by position in the financial year rather than by
  // calendar month, so an April-start club compares April with April
  const monthly: MonthPoint[] = []
  const rows = db.prepare(
    `SELECT substr(je.entry_date, 1, 7) AS ym, a.type AS type,
            COALESCE(SUM(jl.credit_cents - jl.debit_cents), 0) AS signed
       FROM journal_line jl
       JOIN journal_entry je ON je.id = jl.entry_id
       JOIN account a ON a.id = jl.account_id
      WHERE je.deleted_at IS NULL AND a.type IN ('revenue','expense')
        AND je.entry_date >= ? AND je.entry_date <= ?
      GROUP BY ym, a.type`
  ).all(years[0]!.from, years.at(-1)!.to) as Array<{ ym: string; type: AccountType; signed: number }>

  const lookup = new Map(rows.map((r) => [`${r.ym}|${r.type}`, r.signed]))

  for (let offset = 0; offset < 12; offset++) {
    const income12: number[] = []
    const expense12: number[] = []
    for (const w of years) {
      const d = new Date(`${w.from}T00:00:00Z`)
      d.setUTCMonth(d.getUTCMonth() + offset)
      const ym = d.toISOString().slice(0, 7)
      income12.push(lookup.get(`${ym}|revenue`) ?? 0)
      expense12.push(-(lookup.get(`${ym}|expense`) ?? 0))
    }
    const first = new Date(`${years[0]!.from}T00:00:00Z`)
    first.setUTCMonth(first.getUTCMonth() + offset)
    monthly.push({
      month: offset,
      label: MONTH_SHORT[first.getUTCMonth()] ?? '',
      income: income12,
      expense: expense12,
      net: income12.map((v, i) => v - (expense12[i] ?? 0))
    })
  }

  return { years, income, expenses, net, monthly }
}

// --------------------------------------------------------- months side by side
export interface MonthWindow {
  /** 'YYYY-MM', for keys and for picking the window again. */
  key: string
  /** 'September 2024', as a heading reads. */
  label: string
  /** 'Sep', for a chart axis. */
  short: string
  from: string
  to: string
}

export interface MonthsReport {
  months: MonthWindow[]
  income: ComparisonSection
  expenses: ComparisonSection
  /** Net for each month, in the same order. */
  net: number[]
  /** The three months added together, which is what a quarter is. */
  totals: { income: number; expense: number; net: number }
  /** Bank balance at the close of each month, so a trend is readable. */
  closingBank: number[]
}

/** The last day of the month that `ym` ('YYYY-MM') names. */
function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y as number, m as number, 0))
  return d.toISOString().slice(0, 10)
}

function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y as number, (m as number) - 1 + by, 1))
  return d.toISOString().slice(0, 7)
}

/**
 * Several months side by side, ending with the one asked for.
 *
 * A monthly statement says what happened in one month and a year-on-year page
 * says what happened across years; neither answers "are we drifting?", which
 * is the question a committee asks three or four times a year. Three months
 * beside each other, with the same accounts on the same rows, does.
 */
export function buildMonthsReport(db: DB, endMonth: string, count = 3): MonthsReport {
  const n = Math.max(1, Math.min(24, count))
  const months: MonthWindow[] = []
  for (let i = n - 1; i >= 0; i--) {
    const ym = shiftMonth(endMonth, -i)
    const from = `${ym}-01`
    const [y, m] = ym.split('-').map(Number)
    months.push({
      key: ym,
      label: `${MONTH_NAMES[(m as number) - 1]} ${y}`,
      short: MONTH_SHORT[(m as number) - 1] as string,
      from,
      to: monthEnd(ym)
    })
  }

  const accounts = listAccounts(db, { includeInactive: true })
  const byParent = forest(accounts)
  const perMonth = months.map((w) => accountTotals(db, { from: w.from, to: w.to }))

  const income = sectionAcross('Income', 'revenue', byParent, perMonth)
  const expenses = sectionAcross('Expenses', 'expense', byParent, perMonth)
  const net = income.totals.map((v, i) => v - (expenses.totals[i] ?? 0))

  // Where the money actually stood at each month end -- the figure a committee
  // recognises, and the one that makes a drift obvious.
  const closingBank = months.map((w) => {
    const upTo = accountTotals(db, { to: w.to })
    let total = 0
    for (const a of accounts) {
      if (a.type !== 'asset' || a.is_bank !== 1) continue
      const t = upTo.get(a.id)
      if (t) total += signedBalance(a.type, t.debit, t.credit)
    }
    return total
  })

  return {
    months,
    income,
    expenses,
    net,
    totals: {
      income: income.totals.reduce((a, v) => a + v, 0),
      expense: expenses.totals.reduce((a, v) => a + v, 0),
      net: net.reduce((a, v) => a + v, 0)
    },
    closingBank
  }
}
