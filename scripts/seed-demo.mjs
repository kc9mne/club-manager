import { readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase, setAuditActor } from '../src/main/db/connection.ts'
import { applyMigrations } from '../src/main/db/migrate.ts'
import { installAuditTriggers } from '../src/main/db/audit.ts'
import * as repo from '../src/main/repo.ts'
import * as L from '../src/main/ledger.ts'
import { syncDuesPosting } from '../src/main/postings.ts'
import * as auth from '../src/main/auth.ts'

const ud = process.argv[2]
rmSync(ud, { recursive: true, force: true }); mkdirSync(ud, { recursive: true })
const D = resolve(dirname(fileURLToPath(import.meta.url)), '../src/main/db/migrations')
const db = openDatabase(join(ud, 'data', 'clubmanager.db'))
// every migration on disk, so the demo matches what the app actually builds
applyMigrations(db, readdirSync(D).filter((f) => f.endsWith('.sql')).sort()
  .map((file, i) => ({ version: i + 1, name: file, sql: readFileSync(join(D, file), 'utf8') })))
installAuditTriggers(db)
setAuditActor(db, 'Jane Novak, Treasurer')

const Y = 2026
repo.setSettings(db, {
  setup_complete: '1', operator_name: 'Jane Novak, Treasurer',
  club_name: "Riverbend Sportsmen's Club", club_city: 'Lake Geneva', club_state: 'WI',
  current_term_year: String(Y), backup_dir: join(ud, 'backups'),
  last_backup_at: new Date(Date.now() - 3 * 3600e3).toISOString()
})

const types = repo.listMembershipTypes(db)
const byName = Object.fromEntries(types.map(t => [t.name, t]))
repo.updateMembershipType(db, byName.Individual.id, { annual_dues_cents: 9000, required_work_hours: 8 })
repo.updateMembershipType(db, byName.Family.id,     { annual_dues_cents: 13500, required_work_hours: 12 })
repo.updateMembershipType(db, byName.Senior.id,     { annual_dues_cents: 6500, required_work_hours: 4 })
repo.updateMembershipType(db, byName.Youth.id,      { annual_dues_cents: 3500, required_work_hours: 0 })

// re-read: the objects above were captured before the dues were set
const fresh = Object.fromEntries(repo.listMembershipTypes(db).map(t => [t.name, t]))

const people = [
  ['Gariepy Family',   [['Paul','Gariepy'],['Sam','Gariepy']], 'Family',     'paid',    13500, 'check', '1042'],
  ['Fletcher Family',  [['Ann','Fletcher'],['Dale','Fletcher'],['Rae','Fletcher']], 'Family', 'paid', 13500, 'cash', null],
  ['Nock, Robert',     [['Robert','Nock']],                    'Individual', 'paid',     9000, 'square','R-7781'],
  ['Bowman, Yann',     [['Yann','Bowman']],                    'Individual', 'pending',     0, null, null],
  ['Archer, Zoe',      [['Zoe','Archer']],                     'Youth',      'paid',     3500, 'cash', null],
  ['Stave, Helen',     [['Helen','Stave']],                     'Senior',     'paid',     6500, 'check','882'],
  ['Limb, Gordon',     [['Gordon','Limb']],                     'Individual', 'pending',     0, null, null],
  ['Quiver, Marta',    [['Marta','Quiver']],                    'Individual', 'paid',     9000, 'cash', null],
  ['Riser, Tom',       [['Tom','Riser']],                       'Senior',     'pending',     0, null, null],
  ['Vane, Priya',      [['Priya','Vane'],['Raj','Vane']],       'Family',     'pending',     0, null, null]
]

const activities = ['Mowing the lower range','Target replacement','Clubhouse cleanup','3D shoot setup','Trail clearing','Broadhead range repair']
let n = 0
for (const [hhName, members, typeName, status, paid, method, ref] of people) {
  const hh = repo.createHousehold(db, { name: hhName, city: 'Lake Geneva', state: 'WI' })
  for (const [first, last] of members) {
    const id = repo.createMember(db, {
      household_id: hh, first_name: first, last_name: last,
      member_number: `BF-${String(++n).padStart(3,'0')}`,
      email: `${first.toLowerCase()}@example.org`, phone: '262-555-01' + String(n).padStart(2,'0'),
      joined_on: `20${10 + (n % 15)}-04-1${n % 9}`, is_primary: members[0][0] === first ? 1 : 0
    })
    for (let k = 0; k < (n % 4); k++) {
      repo.createWorkHours(db, {
        member_id: id, term_year: Y, worked_on: `2026-0${4 + k}-1${(n + k) % 9}`,
        hours: [2, 3, 4, 5.5][(n + k) % 4], activity: activities[(n + k) % activities.length]
      })
    }
  }
  const t = fresh[typeName]
  repo.upsertMembership(db, {
    household_id: hh, membership_type_id: t.id, term_year: Y,
    dues_cents: t.annual_dues_cents, amount_paid_cents: paid, status,
    payment_method: method, payment_reference: ref,
    paid_on: status === 'paid' ? '2026-02-0' + (n % 9 + 1) : null
  })
}

// ---------------------------------------------------------------- the books
// Shaped after the monthly statements these clubs' treasurers already keep:
// an opening bank balance, a few deposits split across categories, and the
// handful of expenses that actually recur.
const BANK = 101, UNDEPOSITED = 103, OPENING_EQUITY = 200

L.postEntry(db, {
  entry_date: `${Y - 1}-01-01`, memo: 'Opening balance', source: 'opening',
  lines: [
    { account_id: BANK, debit_cents: 1025319 },
    { account_id: OPENING_EQUITY, credit_cents: 1025319 }
  ]
})

const income = [
  [`${Y}-01-16`, 'A. Fletcher', 'Venmo', [[302, 7500, 'member']]],
  [`${Y}-02-13`, 'R. Nock', 'Venmo', [[301, 9000, 'member']]],
  [`${Y}-04-17`, 'M. Quiver', 'Venmo', [[331, 3000, 'member'], [302, 7500, 'member']]],
  [`${Y}-05-04`, 'Open shoot - gate', 'Cash', [[322, 24000, 'nonmember'], [321, 9000, 'member']]],
  [`${Y}-06-21`, 'Food stand', 'Cash', [[341, 48600, 'nonmember']]],
  [`${Y}-07-19`, 'Raffle tickets', 'Cash', [[342, 31500, 'nonmember']]],
  [`${Y}-08-02`, 'Range punch cards', 'Check', [[313, 12000, 'member']]],
  [`${Y}-09-13`, 'Club wear', 'Square', [[332, 4800, 'member']]]
]
for (const [date, who, how, splits] of income) {
  const total = splits.reduce((a, [, c]) => a + c, 0)
  L.postEntry(db, {
    entry_date: date, payee: who, memo: `${who} - ${how}`,
    lines: [
      { account_id: BANK, debit_cents: total },
      ...splits.map(([acct, cents, scope]) => ({ account_id: acct, credit_cents: cents, member_scope: scope }))
    ]
  })
}

const expenses = [
  [`${Y}-01-08`, 'Ammunition supplier', 441, 36997, 'CC', '9mm and .45'],
  [`${Y}-01-17`, 'Tax preparer', 401, 2500, '1006', 'Form 990-N'],
  [`${Y}-01-17`, 'WI Dept of Administration', 430, 5100, 'DC', 'Raffle licences A & B'],
  [`${Y}-03-04`, 'Grange Insurance', 410, 142500, '1007', 'Annual liability cover'],
  [`${Y}-04-22`, 'Target supplier', 442, 18400, '1008', 'Replacement butts'],
  [`${Y}-06-10`, 'Food stand stock', 450, 22146, 'DC', 'Brats, buns, soda'],
  [`${Y}-07-01`, 'Raffle prize', 450, 54900, '1009', 'Year-end raffle firearm'],
  [`${Y}-08-15`, 'Mowing contractor', 446, 32000, '1010', 'Lower range'],
  [`${Y}-09-02`, 'Associated Bank', 480, 1111, 'DC', 'Service charges'],
  [`${Y}-10-06`, 'Post office', 445, 9400, 'DC', 'PO box rental']
]
for (const [date, payee, acct, cents, ref, memo] of expenses) {
  L.postEntry(db, {
    entry_date: date, payee, reference: ref, memo,
    lines: [
      { account_id: acct, debit_cents: cents },
      { account_id: BANK, credit_cents: cents }
    ]
  })
}

// A prior year, so the year-on-year page has something to compare against.
// Slightly different figures, and one account that did not exist last year.
const PY = Y - 1
const priorIncome = [
  [`${PY}-01-20`, 'Renewals', [[302, 15000, 'member']]],
  [`${PY}-03-11`, 'Renewals', [[301, 18000, 'member']]],
  [`${PY}-05-06`, 'Open shoot - gate', [[322, 18500, 'nonmember'], [321, 7500, 'member']]],
  [`${PY}-06-23`, 'Food stand', [[341, 39000, 'nonmember']]],
  [`${PY}-07-21`, 'Raffle tickets', [[342, 36000, 'nonmember']]],
  [`${PY}-08-05`, 'Range punch cards', [[313, 9000, 'member']]]
]
for (const [date, who, splits] of priorIncome) {
  const total = splits.reduce((a, [, c]) => a + c, 0)
  L.postEntry(db, {
    entry_date: date, payee: who, memo: who,
    lines: [
      { account_id: BANK, debit_cents: total },
      ...splits.map(([acct, cents, scope]) => ({ account_id: acct, credit_cents: cents, member_scope: scope }))
    ]
  })
}
const priorExpenses = [
  [`${PY}-01-12`, 'Ammunition supplier', 441, 29800],
  [`${PY}-02-19`, 'Tax preparer', 401, 2500],
  [`${PY}-03-06`, 'Grange Insurance', 410, 138000],
  [`${PY}-05-14`, 'Target supplier', 442, 15200],
  [`${PY}-06-12`, 'Food stand stock', 450, 17400],
  [`${PY}-07-02`, 'Raffle prize', 450, 48000],
  [`${PY}-08-18`, 'Mowing contractor', 446, 30000],
  [`${PY}-09-03`, 'Associated Bank', 480, 1111]
]
for (const [date, payee, acct, cents] of priorExpenses) {
  L.postEntry(db, {
    entry_date: date, payee, memo: payee,
    lines: [
      { account_id: acct, debit_cents: cents },
      { account_id: BANK, credit_cents: cents }
    ]
  })
}

// clear everything up to the end of September, as if reconciled
for (const row of L.register(db, BANK)) {
  if (row.entry_date <= `${Y}-09-30`) L.setCleared(db, row.line_id, `${Y}-09-30`)
}

// paid memberships post themselves through the same path the app uses
let posted = 0
for (const ms of L.listEntries(db, { limit: 1 }) && repo.listMemberships(db, Y)) {
  if (syncDuesPosting(db, ms.id).posted) posted++
}

// people, so the demo opens on the real sign-in screen
auth.createUser(db, 'Jane Novak', 'treasurer', '1234')
auth.createUser(db, 'Dave Platt', 'officer', '2345')
auth.createUser(db, 'Event Helper', 'volunteer', '3456')

const tb = L.trialBalance(db)
console.log('seeded:', repo.listMembers(db, { termYear: Y }).length, 'members,',
            L.listEntries(db, { limit: 999 }).length, 'transactions,',
            posted, 'dues postings')
console.log('books balance:', tb.balanced, '| bank:',
            (L.register(db, BANK).at(-1)?.running_cents ?? 0) / 100)
console.log('unbalanced entries:', L.unbalancedEntries(db).length)
db.close()
