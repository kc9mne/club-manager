import React, { useState } from 'react'
import { api } from '../api.ts'
import type { MemberRow, WorkHourEntry } from '../../shared/types'
import { Chip, Empty, ErrorBar, Notice, fmtDate, fmtDateTime, useAsync } from '../components/ui.tsx'

/**
 * "What are my hours for 2026 so far?" -- the question members actually ask.
 * The list answers it for everyone at once; picking a person gives the dated
 * breakdown they can be sent.
 */
export default function Hours({ termYear }: { termYear: number }) {
  const [year, setYear] = useState(termYear)
  const [onlyShort, setOnlyShort] = useState(false)
  const [picked, setPicked] = useState<MemberRow | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const settings = useAsync(() => api.getSettings(), [])
  const clubName = settings.data?.['club_name'] || 'Club'
  const members = useAsync(() => api.members({ year }), [year])

  const rows = (members.data ?? [])
    .filter((m) => m.status === 'active' || m.status === 'honorary')
    .filter((m) => !onlyShort || m.work_hours < m.required_hours)

  const totalLogged = rows.reduce((a, m) => a + m.work_hours, 0)
  const shortCount = (members.data ?? []).filter((m) => m.work_hours < m.required_hours).length

  const savePdf = async (who?: MemberRow) => {
    setSaving(true)
    setSaved(null)
    try {
      const name = who ? `${who.first_name} ${who.last_name}` : 'all members'
      const safe = `${clubName} work hours ${year} - ${name}`.replace(/[\\/:*?"<>|]/g, '-')
      const r = await window.bfm.savePdf({
        suggestedName: `${safe}.pdf`,
        title: `${clubName} - work hours ${year}`
      })
      if (r) setSaved(r.path)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Work hours</h1>
          <p className="lede">
            Hours logged against each member for {year}, and how that compares with what their
            membership asks for.
          </p>
        </div>
        <button disabled={saving} onClick={() => void savePdf()}>
          {saving ? 'Making the PDF...' : 'Save the list as PDF'}
        </button>
      </div>

      <div className="print-only print-head">
        <div className="club">{clubName}</div>
        <div className="what">Work hours &mdash; {year}</div>
        <div className="when">Prepared {fmtDateTime(new Date().toISOString())}.</div>
      </div>

      <ErrorBar error={members.error} />

      {saved && (
        <Notice kind="ok" title="PDF saved">
          <span className="mono small">{saved}</span>{' '}
          <button className="btn-link" onClick={() => void window.bfm.openPath(saved)}>Open it</button>
        </Notice>
      )}

      <div className="grid grid-3">
        <div className="card stat">
          <span className="k">Hours logged</span>
          <span className="n">{totalLogged.toLocaleString()}</span>
          <span className="sub">across {rows.length} members</span>
        </div>
        <div className="card stat">
          <span className="k">Still short</span>
          <span className="n">{shortCount}</span>
          <span className="sub">of their requirement</span>
        </div>
        <div className="card stat">
          <span className="k">Season</span>
          <span className="n">{year}</span>
        </div>
      </div>

      <div className="card card-tight">
        <div className="row">
          <label style={{ margin: 0 }}>Year</label>
          <input type="number" value={year} style={{ width: 100 }}
                 onChange={(e) => setYear(Number(e.target.value))} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" checked={onlyShort} style={{ width: 'auto' }}
                   onChange={(e) => setOnlyShort(e.target.checked)} />
            Only those still short
          </label>
          <div className="spacer" />
          <span className="muted small">Click anyone for their dated breakdown.</span>
        </div>
      </div>

      <div className="card">
        {members.loading ? (
          <p className="muted">Loading...</p>
        ) : rows.length === 0 ? (
          <Empty title={onlyShort ? 'Everyone has met their hours' : 'No members yet'}>
            <p className="muted">
              {onlyShort ? `Nobody is short for ${year}.` : 'Add members first.'}
            </p>
          </Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Member</th>
                <th>Household</th>
                <th>Membership</th>
                <th className="num" style={{ width: 90 }}>Logged</th>
                <th className="num" style={{ width: 90 }}>Required</th>
                <th style={{ width: 120 }}>Standing</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const short = m.required_hours - m.work_hours
                return (
                  <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => setPicked(m)}>
                    <td><strong>{m.last_name}, {m.first_name}</strong></td>
                    <td className="muted small">{m.household_name}</td>
                    <td className="muted small">{m.membership_type_name ?? '--'}</td>
                    <td className="num">{m.work_hours || '--'}</td>
                    <td className="num">{m.required_hours || '--'}</td>
                    <td>
                      {m.required_hours === 0
                        ? <span className="muted small">none required</span>
                        : short <= 0
                          ? <Chip kind="ok">met</Chip>
                          : <Chip kind="warn">{short} short</Chip>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {picked && (
        <MemberHours member={picked} year={year} clubName={clubName}
                     onClose={() => setPicked(null)}
                     onSave={() => void savePdf(picked)} saving={saving} />
      )}
    </>
  )
}

function MemberHours({ member, year, clubName, onClose, onSave, saving }: {
  member: MemberRow
  year: number
  clubName: string
  onClose: () => void
  onSave: () => void
  saving: boolean
}) {
  const entries = useAsync(() => api.workHours(member.id, year), [member.id, year])
  const list: WorkHourEntry[] = entries.data ?? []
  const total = list.reduce((a, e) => a + e.hours, 0)
  const short = member.required_hours - total

  return (
    <div className="card" id="member-hours">
      <div className="row">
        <div>
          <h2 style={{ margin: 0 }}>{member.first_name} {member.last_name}</h2>
          <div className="muted small">{clubName} &mdash; work hours for {year}</div>
        </div>
        <div className="spacer" />
        <button disabled={saving} onClick={onSave}>
          {saving ? 'Making the PDF...' : 'Save this as PDF'}
        </button>
        <button onClick={onClose}>Close</button>
      </div>

      <ErrorBar error={entries.error} />

      {list.length === 0 ? (
        <p className="muted" style={{ marginTop: 12 }}>
          Nothing logged for {year} yet.
        </p>
      ) : (
        <table style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th style={{ width: 120 }}>Date</th>
              <th>What they did</th>
              <th className="num" style={{ width: 80 }}>Hours</th>
            </tr>
          </thead>
          <tbody>
            {[...list].reverse().map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{fmtDate(e.worked_on)}</td>
                <td>{e.activity}{e.notes && <div className="muted small">{e.notes}</div>}</td>
                <td className="num">{e.hours}</td>
              </tr>
            ))}
            <tr style={{ borderTop: '2px solid var(--line)' }}>
              <td colSpan={2}><strong>Total logged</strong></td>
              <td className="num"><strong>{total}</strong></td>
            </tr>
            {member.required_hours > 0 && (
              <tr>
                <td colSpan={2}>Required for a {member.membership_type_name ?? ''} membership</td>
                <td className="num">{member.required_hours}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {member.required_hours > 0 && (
        <p style={{ marginTop: 10 }}>
          {short <= 0
            ? <Chip kind="ok">Requirement met{short < 0 ? ` -- ${-short} hours over` : ''}</Chip>
            : <Chip kind="warn">{short} hours still to do</Chip>}
        </p>
      )}
    </div>
  )
}
