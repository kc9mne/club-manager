export type MemberStatus = 'active' | 'lapsed' | 'resigned' | 'deceased' | 'honorary'
export type MembershipStatus = 'pending' | 'paid' | 'waived' | 'void'
export type PaymentMethod = 'cash' | 'check' | 'square' | 'other'

export interface Household {
  id: number
  name: string
  address1: string | null
  address2: string | null
  city: string | null
  state: string | null
  postal_code: string | null
  phone: string | null
  email: string | null
  notes: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface Member {
  id: number
  household_id: number
  member_number: string | null
  first_name: string
  last_name: string
  email: string | null
  phone: string | null
  date_of_birth: string | null
  is_primary: 0 | 1
  status: MemberStatus
  nfaa_number: string | null
  joined_on: string | null
  notes: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface MembershipType {
  id: number
  name: string
  description: string | null
  annual_dues_cents: number
  required_work_hours: number
  covers_household: 0 | 1
  sort_order: number
  active: 0 | 1
  income_account_id: number | null
}

export interface Membership {
  id: number
  household_id: number
  membership_type_id: number
  entity_id: number
  term_year: number
  dues_cents: number
  amount_paid_cents: number
  paid_on: string | null
  payment_method: PaymentMethod | null
  payment_reference: string | null
  status: MembershipStatus
  notes: string | null
}

export interface WorkHourEntry {
  id: number
  member_id: number
  term_year: number
  worked_on: string
  hours: number
  activity: string
  approved_by: string | null
  approved_at: string | null
  notes: string | null
}

/** A member row joined with the things the roster screen needs. */
export interface MemberRow extends Member {
  household_name: string
  membership_status: MembershipStatus | null
  membership_type_name: string | null
  dues_cents: number | null
  amount_paid_cents: number | null
  work_hours: number
  required_hours: number
}

export interface AuditEntry {
  id: number
  at: string
  actor: string
  table_name: string
  row_id: number | null
  action: 'insert' | 'update' | 'delete'
  before_json: string | null
  after_json: string | null
}

export const money = (cents: number | null | undefined): string =>
  cents == null ? '--' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/**
 * The key a spreadsheet category column is mapped to an account under.
 *
 * Both sides of the import wizard build this, so it lives here rather than
 * being spelled out twice: a mismatch between them would silently leave every
 * column looking unmatched.
 */
export function categoryKey(kind: 'income' | 'expense', header: string): string {
  return `${kind}:${header}`
}

/**
 * What the updater is doing, as both sides of the app need to describe it.
 *
 * It lives here rather than in the main process because the renderer project
 * cannot see src/main -- that boundary is the point, and reaching across it
 * for a type is how it starts to rot.
 */
export type UpdateStage =
  | 'idle'
  | 'checking'
  | 'uptodate'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'
  | 'unsupported'

export interface UpdateState {
  stage: UpdateStage
  /** The version published on GitHub, once one is known. */
  version: string | null
  /** 0-100 while downloading. */
  percent: number
  /** What went wrong, in words a treasurer can act on. */
  message: string | null
  /** When the last check finished, ISO. */
  checkedAt: string | null
  /** The version this copy is. */
  current: string
}
