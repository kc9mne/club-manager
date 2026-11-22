import React, { useState } from 'react'
import { api } from '../api.ts'
import { Chip, Drawer, Empty, ErrorBar, Field, MoneyInput, fmtDate, fmtMoney, useAsync }
  from '../components/ui.tsx'
import type { Membership, MembershipStatus, MembershipType, PaymentMethod } from '../../shared/types'

interface HouseholdLine {
  householdId: number
  householdName: string
  people: string[]
  membership: Membership | null
}

export default function Dues({ termYear }: { termYear: number }) {
  const [editing, setEditing] = useState<HouseholdLine | null>(null)
  const [onlyOwing, setOnlyOwing] = useState(false)

  const members = useAsync(() => api.members({ year: termYear }), [termYear])
  const memberships = useAsync(() => api.memberships(termYear), [termYear])
  const types = useAsync(() => api.membershipTypes(), [])

  const byHousehold = new Map<number, HouseholdLine>()
  for (const m of members.data ?? []) {
    let line = byHousehold.get(m.household_id)
    if (!line) {
      line = { householdId: m.household_id, householdName: m.household_name, people: [], membership: null }
      byHousehold.set(m.household_id, line)
    }
    line.people.push(`${m.first_name} ${m.last_name}`.trim())
  }
  for (const ms of memberships.data ?? []) {
    const line = byHousehold.get(ms.household_id)
    if (line) line.membership = ms
  }

  let lines = [...byHousehold.values()].sort((a, b) => a.householdName.localeCompare(b.householdName))
  if (onlyOwing) lines = lines.filter((l) => l.membership?.status !== 'paid' && l.membership?.status !== 'waived')

  const billed = lines.reduce((a, l) => a + (l.membership?.dues_cents ?? 0), 0)
  const collected = lines.reduce((a, l) => a + (l.membership?.amount_paid_cents ?? 0), 0)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dues &amp; Renewals</h1>
          <p className="lede">
            Dues are charged per household for the {termYear} season. Click any row to set the
            membership type or record a payment.
          </p>
        </div>
      </div>

      <ErrorBar error={members.error ?? memberships.error} />

      <div className="grid grid-3">
        <div className="card stat">
          <span className="k">Billed</span><span className="n">{fmtMoney(billed)}</span>
        </div>
        <div className="card stat">
          <span className="k">Collected</span><span className="n">{fmtMoney(collected)}</span>
        </div>
        <div className="card stat">
          <span className="k">Outstanding</span>
          <span className="n">{fmtMoney(Math.max(0, billed - collected))}</span>
        </div>
      </div>

      <div className="card card-tight">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
          <input type="checkbox" checked={onlyOwing} onChange={(e) => setOnlyOwing(e.target.checked)}
                 style={{ width: 'auto' }} />
          Show only households that still owe
        </label>
      </div>

      <div className="card">
        {lines.length === 0 ? (
          <Empty title={onlyOwing ? 'Everyone is paid up' : 'No households yet'}>
            <p className="muted">
              {onlyOwing ? `Nothing outstanding for ${termYear}.` : 'Add members first.'}
            </p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Household</th>
                  <th>Membership</th>
                  <th>Status</th>
                  <th className="num">Dues</th>
                  <th className="num">Paid</th>
                  <th>Method</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => {
                  const ms = l.membership
                  const typeName = (types.data ?? []).find((t) => t.id === ms?.membership_type_id)?.name
                  return (
                    <tr key={l.householdId} style={{ cursor: 'pointer' }} onClick={() => setEditing(l)}>
                      <td>
                        <strong>{l.householdName}</strong>
                        <div className="muted small">{l.people.join(', ')}</div>
                      </td>
                      <td>{typeName ?? <span className="muted small">not set</span>}</td>
                      <td>
                        {ms
                          ? <Chip kind={ms.status === 'paid' ? 'ok' : ms.status === 'void' ? 'mute' : 'warn'}>
                              {ms.status}
                            </Chip>
                          : <Chip kind="mute">no record</Chip>}
                      </td>
                      <td className="num">{fmtMoney(ms?.dues_cents)}</td>
                      <td className="num">{fmtMoney(ms?.amount_paid_cents)}</td>
                      <td>
                        {ms?.payment_method ?? <span className="muted">--</span>}
                        {ms?.paid_on && <div className="muted small">{fmtDate(ms.paid_on)}</div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editing && (
        <DuesDrawer
          line={editing}
          termYear={termYear}
          types={types.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); memberships.reload(); members.reload() }}
        />
      )}
    </>
  )
}

function DuesDrawer({ line, termYear, types, onClose, onSaved }: {
  line: HouseholdLine
  termYear: number
  types: MembershipType[]
  onClose: () => void
  onSaved: () => void
}) {
  const ms = line.membership
  const [typeId, setTypeId] = useState<number | ''>(ms?.membership_type_id ?? (types[0]?.id ?? ''))
  const [duesCents, setDuesCents] = useState(ms?.dues_cents ?? (types[0]?.annual_dues_cents ?? 0))
  const [paidCents, setPaidCents] = useState(ms?.amount_paid_cents ?? 0)
  const [paidOn, setPaidOn] = useState(ms?.paid_on ?? '')
  const [method, setMethod] = useState<PaymentMethod | ''>(ms?.payment_method ?? '')
  const [reference, setReference] = useState(ms?.payment_reference ?? '')
  const [status, setStatus] = useState<MembershipStatus>(ms?.status ?? 'pending')
  const [notes, setNotes] = useState(ms?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Picking a type pulls its standard dues, but the treasurer can override. */
  const chooseType = (id: number) => {
    setTypeId(id)
    const t = types.find((x) => x.id === id)
    if (t && (ms == null || duesCents === 0)) setDuesCents(t.annual_dues_cents)
  }

  const markPaidInFull = () => {
    setPaidCents(duesCents)
    setStatus('paid')
    if (!paidOn) setPaidOn(new Date().toISOString().slice(0, 10))
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.saveMembership({
        household_id: line.householdId,
        membership_type_id: typeId,
        term_year: termYear,
        dues_cents: duesCents,
        amount_paid_cents: paidCents,
        paid_on: paidOn || null,
        payment_method: method || null,
        payment_reference: reference.trim() || null,
        status,
        notes: notes.trim() || null
      })
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const short = duesCents - paidCents

  return (
    <Drawer
      title={line.householdName}
      subtitle={`${termYear} dues -- ${line.people.join(', ')}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn-primary" disabled={busy || typeId === ''} onClick={() => void save()}>
            {busy ? 'Saving...' : 'Save'}
          </button>
          <button onClick={onClose} disabled={busy}>Cancel</button>
        </>
      }
    >
      <ErrorBar error={error} />

      <Field label="Membership type">
        <select value={typeId} onChange={(e) => chooseType(Number(e.target.value))}>
          {types.length === 0 && <option value="">No types set up yet</option>}
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} -- {fmtMoney(t.annual_dues_cents)}
            </option>
          ))}
        </select>
      </Field>

      <div className="field-row">
        <Field label="Dues charged">
          <MoneyInput cents={duesCents} onChange={setDuesCents} />
        </Field>
        <Field label="Amount paid">
          <MoneyInput cents={paidCents} onChange={setPaidCents} />
        </Field>
      </div>

      {short > 0 && status !== 'waived' && (
        <p className="small" style={{ color: 'var(--warn)' }}>
          Still owing {fmtMoney(short)}.{' '}
          <button className="btn-link" onClick={markPaidInFull}>Mark paid in full</button>
        </p>
      )}
      {short < 0 && (
        <p className="small" style={{ color: 'var(--warn)' }}>
          Overpaid by {fmtMoney(-short)}. Check the amount before saving.
        </p>
      )}

      <div className="field-row">
        <Field label="Date paid">
          <input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
        <Field label="How they paid">
          <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | '')}>
            <option value="">--</option>
            <option value="cash">Cash</option>
            <option value="check">Check</option>
            <option value="square">Square</option>
            <option value="other">Other</option>
          </select>
        </Field>
      </div>

      <Field label="Reference" hint="Check number, or the Square receipt number.">
        <input value={reference} onChange={(e) => setReference(e.target.value)} />
      </Field>

      <Field label="Status">
        <select value={status} onChange={(e) => setStatus(e.target.value as MembershipStatus)}>
          <option value="pending">Pending -- not paid yet</option>
          <option value="paid">Paid</option>
          <option value="waived">Waived -- no dues owed</option>
          <option value="void">Void -- entered by mistake</option>
        </select>
      </Field>

      <Field label="Notes">
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </Drawer>
  )
}
