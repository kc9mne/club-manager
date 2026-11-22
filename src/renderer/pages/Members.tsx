import React, { useState } from 'react'
import { api } from '../api.ts'
import { Chip, Drawer, Empty, ErrorBar, Field, Notice, fmtDate, useAsync }
  from '../components/ui.tsx'
import type { Household, MemberRow, MemberStatus, WorkHourEntry } from '../../shared/types'

const STATUS_CHIP: Record<MemberStatus, 'ok' | 'warn' | 'bad' | 'mute'> = {
  active: 'ok', honorary: 'ok', lapsed: 'warn', resigned: 'mute', deceased: 'mute'
}

interface Draft {
  id?: number
  household_id: number | ''
  newHouseholdName: string
  first_name: string
  last_name: string
  email: string
  phone: string
  member_number: string
  nfaa_number: string
  joined_on: string
  date_of_birth: string
  status: MemberStatus
  notes: string
}

const emptyDraft = (): Draft => ({
  household_id: '', newHouseholdName: '', first_name: '', last_name: '', email: '', phone: '',
  member_number: '', nfaa_number: '', joined_on: '', date_of_birth: '', status: 'active', notes: ''
})

export default function Members({ termYear }: { termYear: number }) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const members = useAsync(() => api.members({ year: termYear, q, status }), [termYear, q, status])
  const households = useAsync(() => api.households(), [])

  const openNew = () => { setError(null); setDraft(emptyDraft()) }

  const openExisting = async (row: MemberRow) => {
    setError(null)
    const m = await api.member(row.id)
    setDraft({
      id: m.id,
      household_id: m.household_id,
      newHouseholdName: '',
      first_name: m.first_name,
      last_name: m.last_name,
      email: m.email ?? '',
      phone: m.phone ?? '',
      member_number: m.member_number ?? '',
      nfaa_number: m.nfaa_number ?? '',
      joined_on: m.joined_on ?? '',
      date_of_birth: m.date_of_birth ?? '',
      status: m.status,
      notes: m.notes ?? ''
    })
  }

  const save = async () => {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      let householdId = draft.household_id
      if (householdId === '') {
        const name = draft.newHouseholdName.trim()
          || `${draft.last_name}, ${draft.first_name}`.replace(/,\s*$/, '')
        householdId = (await api.createHousehold({ name })).id
      }
      const body = {
        household_id: householdId,
        first_name: draft.first_name.trim(),
        last_name: draft.last_name.trim(),
        email: draft.email.trim() || null,
        phone: draft.phone.trim() || null,
        member_number: draft.member_number.trim() || null,
        nfaa_number: draft.nfaa_number.trim() || null,
        joined_on: draft.joined_on || null,
        date_of_birth: draft.date_of_birth || null,
        status: draft.status,
        notes: draft.notes.trim() || null
      }
      if (draft.id) await api.updateMember(draft.id, body)
      else await api.createMember({ ...body, is_primary: 1 })

      setDraft(null)
      members.reload()
      households.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!draft?.id) return
    setBusy(true)
    try {
      await api.deleteMember(draft.id)
      setDraft(null)
      members.reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const rows = members.data ?? []

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Members</h1>
          <p className="lede">
            Everyone on the books. Dues status and work hours are for the {termYear} season.
            Amounts are charged per household -- see Dues &amp; Renewals for the money.
          </p>
        </div>
        <button className="btn-primary" onClick={openNew}>Add a member</button>
      </div>

      <ErrorBar error={members.error} />

      <div className="card card-tight">
        <div className="row">
          <input placeholder="Search by name, email, member number or household"
                 value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 260 }} />
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 170 }}>
            <option value="">Everyone</option>
            <option value="active">Active</option>
            <option value="lapsed">Lapsed</option>
            <option value="honorary">Honorary</option>
            <option value="resigned">Resigned</option>
            <option value="deceased">Deceased</option>
          </select>
          <span className="muted small nowrap">{rows.length} shown</span>
        </div>
      </div>

      <div className="card">
        {members.loading ? (
          <p className="muted">Loading...</p>
        ) : rows.length === 0 ? (
          <Empty title={q || status ? 'Nobody matches that' : 'No members yet'}>
            {q || status
              ? <p className="muted">Try a different search.</p>
              : <p className="muted">Add someone, or bring in the club's spreadsheet from the Import screen.</p>}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Household</th>
                  <th>Status</th>
                  <th>{termYear} dues</th>
                  <th className="num">Work hrs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => void openExisting(m)}>
                    <td>
                      <strong>{m.last_name}, {m.first_name}</strong>
                      {m.member_number && <div className="muted small">#{m.member_number}</div>}
                    </td>
                    <td>{m.household_name}</td>
                    <td><Chip kind={STATUS_CHIP[m.status]}>{m.status}</Chip></td>
                    <td>
                      {m.membership_status
                        ? <Chip kind={m.membership_status === 'paid' ? 'ok'
                                     : m.membership_status === 'void' ? 'mute' : 'warn'}>
                            {m.membership_status}
                          </Chip>
                        : <span className="muted small">not set up</span>}
                      {m.membership_type_name && <div className="muted small">{m.membership_type_name}</div>}
                    </td>
                    <td className="num">{m.work_hours || '--'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {draft && (
        <MemberDrawer
          draft={draft}
          setDraft={setDraft}
          households={households.data ?? []}
          termYear={termYear}
          busy={busy}
          error={error}
          onSave={() => void save()}
          onRemove={() => void remove()}
          onClose={() => setDraft(null)}
        />
      )}
    </>
  )
}

function MemberDrawer({ draft, setDraft, households, termYear, busy, error, onSave, onRemove, onClose }: {
  draft: Draft
  setDraft: (d: Draft) => void
  households: Household[]
  termYear: number
  busy: boolean
  error: string | null
  onSave: () => void
  onRemove: () => void
  onClose: () => void
}) {
  const [confirmRemove, setConfirmRemove] = useState(false)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v })
  const valid = draft.last_name.trim().length > 0

  return (
    <Drawer
      title={draft.id ? `${draft.first_name} ${draft.last_name}`.trim() || 'Member' : 'Add a member'}
      subtitle={draft.id ? 'Changes are recorded in the activity log.' : undefined}
      onClose={onClose}
      footer={
        <>
          <button className="btn-primary" disabled={!valid || busy} onClick={onSave}>
            {busy ? 'Saving...' : draft.id ? 'Save changes' : 'Add member'}
          </button>
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          {draft.id && (
            confirmRemove
              ? <button className="btn-danger" disabled={busy} onClick={onRemove}>
                  Really remove
                </button>
              : <button className="btn-danger" disabled={busy} onClick={() => setConfirmRemove(true)}>
                  Remove
                </button>
          )}
        </>
      }
    >
      <ErrorBar error={error} />

      {confirmRemove && (
        <Notice kind="warn" title="Removing keeps the history">
          The member comes off the roster but their record and everything they did stays in the
          activity log, so this can be undone by an officer later.
        </Notice>
      )}

      <div className="field-row">
        <Field label="First name">
          <input value={draft.first_name} onChange={(e) => set('first_name', e.target.value)} />
        </Field>
        <Field label="Last name">
          <input value={draft.last_name} onChange={(e) => set('last_name', e.target.value)} />
        </Field>
      </div>

      <Field label="Household"
             hint="A family membership is one household with several people in it.">
        <select value={draft.household_id}
                onChange={(e) => set('household_id', e.target.value === '' ? '' : Number(e.target.value))}>
          <option value="">-- Create a new household --</option>
          {households.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
      </Field>

      {draft.household_id === '' && (
        <Field label="New household name"
               hint="Leave blank and it will be named after this member.">
          <input value={draft.newHouseholdName}
                 onChange={(e) => set('newHouseholdName', e.target.value)}
                 placeholder="e.g. Gariepy Family" />
        </Field>
      )}

      <div className="field-row">
        <Field label="Email">
          <input value={draft.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label="Phone">
          <input value={draft.phone} onChange={(e) => set('phone', e.target.value)} />
        </Field>
      </div>

      <div className="field-row">
        <Field label="Member number">
          <input value={draft.member_number} onChange={(e) => set('member_number', e.target.value)} />
        </Field>
        <Field label="NFAA number">
          <input value={draft.nfaa_number} onChange={(e) => set('nfaa_number', e.target.value)} />
        </Field>
      </div>

      <div className="field-row">
        <Field label="Joined">
          <input type="date" value={draft.joined_on} onChange={(e) => set('joined_on', e.target.value)} />
        </Field>
        <Field label="Date of birth" hint="Used for youth and senior rates.">
          <input type="date" value={draft.date_of_birth}
                 onChange={(e) => set('date_of_birth', e.target.value)} />
        </Field>
      </div>

      <Field label="Status">
        <select value={draft.status} onChange={(e) => set('status', e.target.value as MemberStatus)}>
          <option value="active">Active</option>
          <option value="lapsed">Lapsed</option>
          <option value="honorary">Honorary</option>
          <option value="resigned">Resigned</option>
          <option value="deceased">Deceased</option>
        </select>
      </Field>

      <Field label="Notes">
        <textarea rows={3} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
      </Field>

      {draft.id && <WorkHours memberId={draft.id} termYear={termYear} />}
    </Drawer>
  )
}

function WorkHours({ memberId, termYear }: { memberId: number; termYear: number }) {
  const entries = useAsync(() => api.workHours(memberId, termYear), [memberId, termYear])
  const [worked, setWorked] = useState(new Date().toISOString().slice(0, 10))
  const [hours, setHours] = useState('')
  const [activity, setActivity] = useState('')
  const [error, setError] = useState<string | null>(null)

  const list: WorkHourEntry[] = entries.data ?? []
  const total = list.reduce((a, e) => a + e.hours, 0)

  const add = async () => {
    setError(null)
    try {
      await api.addWorkHours({
        member_id: memberId, term_year: termYear, worked_on: worked,
        hours: Number(hours), activity: activity.trim()
      })
      setHours('')
      setActivity('')
      entries.reload()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const canAdd = Number(hours) > 0 && activity.trim().length > 0 && worked !== ''

  return (
    <div style={{ marginTop: 24, borderTop: '1px solid var(--line)', paddingTop: 18 }}>
      <h3>Work hours for {termYear}</h3>
      <p className="muted small">Total logged: <strong>{total || 0}</strong> hours</p>

      <ErrorBar error={error} />

      {list.length > 0 && (
        <table style={{ marginBottom: 12 }}>
          <tbody>
            {list.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{fmtDate(e.worked_on)}</td>
                <td>{e.activity}</td>
                <td className="num">{e.hours}</td>
                <td className="num" style={{ width: 34 }}>
                  <button className="btn-link" title="Remove"
                          onClick={() => void api.deleteWorkHours(e.id).then(() => entries.reload())}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="row">
        <input type="date" value={worked} onChange={(e) => setWorked(e.target.value)}
               style={{ width: 150 }} />
        <input placeholder="What they did" value={activity}
               onChange={(e) => setActivity(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
        <input type="number" min={0.5} step={0.5} placeholder="Hrs" value={hours}
               onChange={(e) => setHours(e.target.value)} style={{ width: 80 }} />
        <button disabled={!canAdd} onClick={() => void add()}>Log</button>
      </div>
    </div>
  )
}
