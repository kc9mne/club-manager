import type {
  AuditEntry, Household, Member, MemberRow, Membership, MembershipType, WorkHourEntry
} from '../shared/types'
import type { UpdateState } from '../shared/types.ts'

export interface BfmBridge {
  config(): Promise<{ apiBase: string; token: string; dataDir: string; portable: boolean }>
  chooseFolder(title: string): Promise<string | null>
  chooseCsv(): Promise<{ path: string; text: string } | null>
  chooseLogo(): Promise<{ file?: string; error?: string } | null>
  clearLogo(): Promise<{ ok: true }>
  savePdf(opts: { suggestedName: string; title?: string; landscape?: boolean }):
    Promise<{ path: string } | null>
  chooseWorkbook(): Promise<WorkbookReading | null>
  addClubShortcut(clubName: string):
    Promise<{ link: string; folder: string; inUse: boolean } | { error: string } | null>
  updateState(): Promise<UpdateState>
  checkForUpdate(): Promise<UpdateState>
  downloadUpdate(): Promise<UpdateState>
  installUpdate(): Promise<void>
  onUpdateState(fn: (s: UpdateState) => void): () => void
  openPath(path: string): Promise<void>
  revealPath(path: string): Promise<void>
  setOperator(name: string): Promise<void>
}

declare global {
  interface Window { bfm: BfmBridge }
}

let base = ''
let token = ''
let session = ''
let appInfo = { dataDir: '', portable: false }

export type Role = 'treasurer' | 'officer' | 'volunteer'
export interface SignedIn { name: string; role: Role; capabilities: string[] }

export const setSession = (t: string): void => { session = t }
export const clearSession = (): void => { session = '' }

export const info = (): { dataDir: string; portable: boolean } => appInfo

export async function initApi(): Promise<void> {
  const cfg = await window.bfm.config()
  base = cfg.apiBase
  token = cfg.token
  appInfo = { dataDir: cfg.dataDir, portable: cfg.portable }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-bfm-token': token,
      ...(session ? { 'x-bfm-session': session } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`)
  return data as T
}

const qs = (params: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

export interface SnapshotInfo { file: string; path: string; takenAt: string; bytes: number }
export interface BackupRunResult { ok: boolean; snapshot?: SnapshotInfo; error?: string; pruned: string[] }
export interface PlannedRow {
  line: number
  action: 'create' | 'skip'
  member: Record<string, unknown>
  householdName: string
  issues: string[]
}
export interface ImportPlan {
  columns: string[]
  mapping: Record<string, string>
  rows: PlannedRow[]
  summary: { total: number; willCreate: number; willSkip: number; newHouseholds: number }
}

export interface WorkHourEntryRow {
  id: number
  member_id: number
  term_year: number
  worked_on: string
  hours: number
  activity: string
  notes: string | null
}

export type AccountType = 'asset' | 'liability' | 'net_assets' | 'revenue' | 'expense'
export type MemberScope = 'member' | 'nonmember' | 'n/a'

export interface Account {
  id: number
  entity_id: number
  parent_id: number | null
  code: string
  name: string
  type: AccountType
  is_bank: 0 | 1
  fundraising: 0 | 1
  startup_funds: 0 | 1
  description: string | null
  sort_order: number
  active: 0 | 1
}

export interface JournalLine {
  id: number
  entry_id: number
  account_id: number
  debit_cents: number
  credit_cents: number
  memo: string | null
  member_scope: MemberScope
  cleared_on: string | null
  account_code?: string
  account_name?: string
}

export interface JournalEntry {
  id: number
  entry_date: string
  memo: string | null
  reference: string | null
  payee: string | null
  source: 'manual' | 'dues' | 'import' | 'opening'
  source_id: number | null
  lines: JournalLine[]
}

export interface RegisterRow {
  line_id: number
  entry_id: number
  entry_date: string
  payee: string | null
  memo: string | null
  reference: string | null
  source: string
  debit_cents: number
  credit_cents: number
  cleared_on: string | null
  running_cents: number
  other_accounts: string | null
}

export interface StatementLine {
  id: number
  parent_id: number | null
  depth: number
  code: string
  name: string
  type: AccountType
  isParent: boolean
  /** A real bank or cash account, listed on the balance sheet even at zero. */
  isBank: boolean
  /** Fundraising, shown apart from ordinary running on the printed statement. */
  fundraising: boolean
  /** A change float out at an event: club money, neither income nor expense. */
  startupFunds: boolean
  opening: number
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
  /** First day of the club's financial year containing `to`. */
  yearStart: string
  balanceSheet: {
    assets: StatementSection
    liabilities: StatementSection
    equity: StatementSection
    netIncome: { period: number; ytd: number }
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

export interface ParsedFinancialRow {
  sheet: string
  excelRow: number
  kind: 'income' | 'expense'
  date: string
  payee: string | null
  reference: string | null
  note: string | null
  statedCents: number
  splitCents: number
  cleared: boolean
  splits: Array<{ header: string; cents: number }>
}

export interface WorkbookReading {
  path: string
  layouts: Array<{
    name: string
    kind: 'income' | 'expense'
    categories: Array<{ col: number; header: string }>
  }>
  rows: ParsedFinancialRow[]
  skipped: string[]
  /** Each register's own totals row against what was read off it. */
  totals: Array<{ sheet: string; statedCents: number | null; readCents: number }>
}

export interface PlannedFinancialEntry {
  sheet: string
  excelRow: number
  date: string
  description: string
  amountCents: number
  kind: 'income' | 'expense'
  action: 'post' | 'skip' | 'already' | 'changed'
  issues: string[]
}

export interface FinancialPlan {
  entries: PlannedFinancialEntry[]
  unmappedHeaders: string[]
  summary: {
    total: number; willPost: number; willUpdate: number
    alreadyImported: number; skipped: number
    incomeCents: number; expenseCents: number; years: number[]
  }
}

export interface ComparisonLine {
  id: number
  depth: number
  code: string
  name: string
  type: AccountType
  isParent: boolean
  amounts: number[]
  change: number
  changePercent: number | null
}

export interface Comparison {
  years: Array<{ label: string; from: string; to: string }>
  income: { title: string; lines: ComparisonLine[]; totals: number[] }
  expenses: { title: string; lines: ComparisonLine[]; totals: number[] }
  net: number[]
  monthly: Array<{ month: number; label: string; net: number[]; income: number[]; expense: number[] }>
}

export interface MonthsReport {
  months: Array<{ key: string; label: string; short: string; from: string; to: string }>
  income: { title: string; lines: ComparisonLine[]; totals: number[] }
  expenses: { title: string; lines: ComparisonLine[]; totals: number[] }
  net: number[]
  totals: { income: number; expense: number; net: number }
  closingBank: number[]
}

export interface NonMemberIncome {
  memberCents: number
  nonMemberCents: number
  untaggedCents: number
  totalCents: number
  nonMemberPercent: number
  overThreshold: boolean
  byAccount: Array<{ code: string; name: string; member: number; nonMember: number; untagged: number }>
}

export const api = {
  health: () => call<{ status: string; schemaVersion: number; integrity: string }>('GET', '/health'),

  getSettings: () => call<Record<string, string>>('GET', '/settings'),
  saveSettings: (v: Record<string, string>) => call<Record<string, string>>('PUT', '/settings', v),

  membershipTypes: (all = false) =>
    call<MembershipType[]>('GET', `/membership-types${all ? '?all=1' : ''}`),
  createMembershipType: (b: Record<string, unknown>) =>
    call<{ id: number }>('POST', '/membership-types', b),
  updateMembershipType: (id: number, b: Record<string, unknown>) =>
    call<{ ok: true }>('PUT', `/membership-types/${id}`, b),

  households: () => call<Household[]>('GET', '/households'),
  household: (id: number) => call<Household>('GET', `/households/${id}`),
  createHousehold: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/households', b),
  updateHousehold: (id: number, b: Record<string, unknown>) => call<{ ok: true }>('PUT', `/households/${id}`, b),
  deleteHousehold: (id: number) => call<{ ok: true }>('DELETE', `/households/${id}`),

  members: (p: { year?: number; q?: string; status?: string } = {}) =>
    call<MemberRow[]>('GET', `/members${qs(p)}`),
  member: (id: number) => call<Member>('GET', `/members/${id}`),
  createMember: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/members', b),
  updateMember: (id: number, b: Record<string, unknown>) => call<{ ok: true }>('PUT', `/members/${id}`, b),
  deleteMember: (id: number) => call<{ ok: true }>('DELETE', `/members/${id}`),

  memberships: (year: number) => call<Membership[]>('GET', `/memberships${qs({ year })}`),
  membershipFor: (householdId: number, year: number) =>
    call<Membership | null>('GET', `/memberships/${householdId}${qs({ year })}`),
  saveMembership: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/memberships', b),
  voidMembership: (id: number) => call<{ ok: true }>('DELETE', `/memberships/${id}`),

  workHours: (memberId: number, year: number) =>
    call<WorkHourEntry[]>('GET', `/work-hours${qs({ member_id: memberId, year })}`),
  addWorkHours: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/work-hours', b),
  deleteWorkHours: (id: number) => call<{ ok: true }>('DELETE', `/work-hours/${id}`),

  recentAudit: (limit = 200) => call<AuditEntry[]>('GET', `/audit${qs({ limit })}`),
  auditFor: (table: string, id: number) => call<AuditEntry[]>('GET', `/audit/${table}/${id}`),

  backupList: () => call<SnapshotInfo[]>('GET', '/backup/list'),
  backupRun: () => call<BackupRunResult>('POST', '/backup/run', {}),
  backupVerify: () => call<{ ok: boolean; file: string; error?: string }>('POST', '/backup/verify', {}),

  importPlan: (csv: string, mapping: Record<string, string> = {}) =>
    call<ImportPlan>('POST', '/import/members/plan', { csv, mapping }),
  importApply: (csv: string, mapping: Record<string, string> = {}) =>
    call<{ created: number; skipped: number; householdsCreated: number }>(
      'POST', '/import/members/apply', { csv, mapping }),

  // ------------------------------------------------------------- accounting
  accounts: (all = false) => call<Account[]>('GET', `/accounts${all ? '?all=1' : ''}`),
  createAccount: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/accounts', b),
  updateAccount: (id: number, b: Record<string, unknown>) => call<{ ok: true }>('PUT', `/accounts/${id}`, b),
  deleteAccount: (id: number) => call<{ ok: true }>('DELETE', `/accounts/${id}`),

  entries: (p: { from?: string; to?: string; account?: number; limit?: number } = {}) =>
    call<JournalEntry[]>('GET', `/entries${qs(p)}`),
  entry: (id: number) => call<JournalEntry>('GET', `/entries/${id}`),
  postEntry: (b: Record<string, unknown>) => call<{ id: number }>('POST', '/entries', b),
  updateEntry: (id: number, b: Record<string, unknown>) => call<{ ok: true }>('PUT', `/entries/${id}`, b),
  voidEntry: (id: number) => call<{ ok: true }>('DELETE', `/entries/${id}`),

  register: (accountId: number, p: { from?: string; to?: string } = {}) =>
    call<RegisterRow[]>('GET', `/register/${accountId}${qs(p)}`),
  setCleared: (lineId: number, cleared_on: string | null) =>
    call<{ ok: true }>('POST', `/register/lines/${lineId}/cleared`, { cleared_on }),

  statement: (from: string, to: string, includeEmpty = false) =>
    call<Statement>('GET', `/reports/statement${qs({ from, to, empty: includeEmpty ? 1 : undefined })}`),
  comparison: (asOf: string, years = 3) =>
    call<Comparison>('GET', `/reports/comparison${qs({ asOf, years })}`),
  accountBalance: (id: number) =>
    call<{ cents: number }>('GET', `/accounts/${id}/balance`).then((r) => r.cents),
  months: (end: string, count = 3) =>
    call<MonthsReport>('GET', `/reports/months${qs({ end, count })}`),
  nonMemberIncome: (year: number) => call<NonMemberIncome>('GET', `/reports/nonmember${qs({ year })}`),
  ledgerHealth: () => call<{
    unbalanced: Array<{ id: number; entry_date: string; difference: number }>
    balanced: boolean; totalDebit: number; totalCredit: number
  }>('GET', '/reports/ledger-health'),

  openingBalances: () => call<{
    asOf: string | null
    entryId: number | null
    accounts: Array<{ account_id: number; code: string; name: string; cents: number }>
  }>('GET', '/opening-balances'),
  saveOpeningBalances: (as_of: string, balances: Array<{ account_id: number; cents: number }>) =>
    call<{ entryId: number | null }>('POST', '/opening-balances', { as_of, balances }),

  // ------------------------------------------------------------------ auth
  authState: () => call<{ needsFirstUser: boolean; signedIn: SignedIn | null }>('GET', '/auth/state'),
  signInUsers: () => call<Array<{ id: number; name: string; role: Role; hasPin: boolean }>>(
    'GET', '/auth/users'),
  signIn: (user_id: number, pin: string) =>
    call<{ token: string; name: string; role: Role; capabilities: string[] }>(
      'POST', '/auth/signin', { user_id, pin }),
  signOut: () => call<{ ok: true }>('POST', '/auth/signout', {}),
  createFirstUser: (name: string, pin: string) =>
    call<{ id: number }>('POST', '/auth/first-user', { name, pin }),

  // --------------------------------------------------------- forgotten PIN
  recoveryAvailable: () =>
    call<{ exists: boolean; lockedUntil: string | null }>('GET', '/auth/recovery'),
  recoverPin: (user_id: number, code: string, pin: string) =>
    call<{ name: string }>('POST', '/auth/recover', { user_id, code, pin }),
  recoveryState: () => call<{
    exists: boolean; lockedUntil: string | null; createdAt: string | null; lastUsedAt: string | null
  }>('GET', '/recovery'),
  newRecoveryCode: () =>
    call<{ code: string; path: string | null }>('POST', '/recovery/new', {}),

  users: (all = false) => call<Array<{
    id: number; name: string; role: Role; active: 0 | 1; hasPin: boolean; last_seen_at: string | null
  }>>('GET', `/users${all ? '?all=1' : ''}`),
  createUser: (b: { name: string; role: Role; pin?: string }) => call<{ id: number }>('POST', '/users', b),
  updateUser: (id: number, b: Record<string, unknown>) => call<{ ok: true }>('PUT', `/users/${id}`, b),
  setUserPin: (id: number, pin: string) => call<{ ok: true }>('POST', `/users/${id}/pin`, { pin }),
  deleteUser: (id: number) => call<{ ok: true }>('DELETE', `/users/${id}`),

  guessFinancialMapping: (headers: Array<{ header: string; kind: string }>) =>
    call<Record<string, number>>('POST', '/import/financials/guess', { headers }),
  planFinancialImport: (rows: ParsedFinancialRow[], mapping: Record<string, number>, bank: number) =>
    call<FinancialPlan>('POST', '/import/financials/plan',
      { rows, mapping, bank_account_id: bank }),
  applyFinancialImport: (rows: ParsedFinancialRow[], mapping: Record<string, number>, bank: number) =>
    call<{ posted: number; updated: number; skipped: number; alreadyImported: number }>(
      'POST', '/import/financials/apply', { rows, mapping, bank_account_id: bank }),

  logo: () => call<{ dataUrl: string | null }>('GET', '/branding/logo')
}
