import React, { useState } from 'react'
import { api } from '../api.ts'
import { Chip, Empty, ErrorBar, Notice, fmtDateTime, useAsync } from '../components/ui.tsx'
import type { AuditEntry } from '../../shared/types'

const TABLE_LABEL: Record<string, string> = {
  member: 'Member',
  household: 'Household',
  membership: 'Dues record',
  membership_type: 'Membership type',
  work_hour_entry: 'Work hours',
  app_setting: 'Setting',
  entity: 'Organisation'
}

const ACTION_CHIP = { insert: 'ok', update: 'warn', delete: 'bad' } as const

/** Which fields actually changed between before and after, ignoring bookkeeping columns. */
function changedFields(e: AuditEntry): Array<{ field: string; from: unknown; to: unknown }> {
  if (!e.before_json || !e.after_json) return []
  try {
    const before = JSON.parse(e.before_json) as Record<string, unknown>
    const after = JSON.parse(e.after_json) as Record<string, unknown>
    return Object.keys(after)
      .filter((k) => k !== 'updated_at' && before[k] !== after[k])
      .map((k) => ({ field: k, from: before[k], to: after[k] }))
  } catch {
    return []
  }
}

const show = (v: unknown): string =>
  v === null || v === undefined || v === '' ? '(blank)' : String(v)

/** The human name of the row a log entry is about, so the list is scannable. */
function subject(e: AuditEntry): string {
  const raw = e.after_json ?? e.before_json
  if (!raw) return ''
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    const name = `${o['first_name'] ?? ''} ${o['last_name'] ?? ''}`.trim()
    if (name) return name
    if (typeof o['name'] === 'string') return o['name']
    if (typeof o['key'] === 'string') return o['key']
    if (typeof o['activity'] === 'string') return o['activity']
  } catch { /* a malformed row should not break the page */ }
  return ''
}

function describe(e: AuditEntry): string {
  const what = TABLE_LABEL[e.table_name] ?? e.table_name
  const who = subject(e)
  const of = who ? ` -- ${who}` : ''
  if (e.action === 'insert') return `${what} added${of}`
  if (e.action === 'delete') return `${what} permanently removed${of}`

  const changes = changedFields(e)
  const deleted = changes.find((c) => c.field === 'deleted_at')
  if (deleted) return deleted.to ? `${what} removed from the roster${of}` : `${what} restored${of}`
  if (changes.length === 0) return `${what} saved with no changes${of}`
  return `${what}${of} -- changed ${changes.map((c) => c.field.replace(/_/g, ' ')).join(', ')}`
}

export default function Activity() {
  const [limit, setLimit] = useState(200)
  const [expanded, setExpanded] = useState<number | null>(null)
  const entries = useAsync(() => api.recentAudit(limit), [limit])

  const rows = entries.data ?? []

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Activity log</h1>
          <p className="lede">
            Every change to the club records, who made it, and what it was before. This cannot be
            edited or deleted by anyone, including the app itself.
          </p>
        </div>
      </div>

      <ErrorBar error={entries.error} />

      <Notice kind="info" title="This is how a mistake gets undone">
        If something was entered wrongly, find it here to see the previous value and put it back by
        hand. Restoring a backup would throw away everything else done since.
      </Notice>

      <div className="card">
        {entries.loading ? (
          <p className="muted">Loading...</p>
        ) : rows.length === 0 ? (
          <Empty title="Nothing recorded yet">
            <p className="muted">Changes will appear here as soon as anyone edits something.</p>
          </Empty>
        ) : (
          <>
            <div className="table-wrap" style={{ maxHeight: '64vh' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 175 }}>When</th>
                    <th style={{ width: 150 }}>Who</th>
                    <th style={{ width: 80 }}>Action</th>
                    <th>What</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const changes = changedFields(e)
                    const open = expanded === e.id
                    return (
                      <React.Fragment key={e.id}>
                        <tr style={{ cursor: changes.length ? 'pointer' : 'default' }}
                            onClick={() => setExpanded(open ? null : e.id)}>
                          <td className="nowrap small">{fmtDateTime(e.at)}</td>
                          <td className="small">{e.actor}</td>
                          <td><Chip kind={ACTION_CHIP[e.action]}>{e.action}</Chip></td>
                          <td className="small">
                            {describe(e)}
                            {changes.length > 0 && (
                              <span className="muted"> {open ? '▾' : '▸'}</span>
                            )}
                          </td>
                        </tr>
                        {open && changes.length > 0 && (
                          <tr>
                            <td colSpan={4} style={{ background: '#faf9f6' }}>
                              <table style={{ margin: 0 }}>
                                <tbody>
                                  {changes.map((c) => (
                                    <tr key={c.field}>
                                      <td style={{ width: 180 }} className="small">
                                        <strong>{c.field.replace(/_/g, ' ')}</strong>
                                      </td>
                                      <td className="small mono">{show(c.from)}</td>
                                      <td style={{ width: 24 }} className="muted">→</td>
                                      <td className="small mono">{show(c.to)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {rows.length >= limit && (
              <button style={{ marginTop: 12 }} onClick={() => setLimit(limit + 500)}>
                Show older entries
              </button>
            )}
          </>
        )}
      </div>
    </>
  )
}
