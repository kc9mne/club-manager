import React from 'react'
import UpdateNotice from '../components/UpdateNotice.tsx'
import { api } from '../api.ts'
import { Chip, ErrorBar, Notice, fmtDateTime, fmtMoney, useAsync } from '../components/ui.tsx'
import type { Page } from '../App.tsx'

const DAY = 24 * 60 * 60 * 1000

export default function Dashboard({ termYear, settings, onGo }: {
  termYear: number
  settings: Record<string, string>
  onGo: (p: Page) => void
}) {
  const members = useAsync(() => api.members({ year: termYear }), [termYear])
  const snapshots = useAsync(() => api.backupList(), [])

  const rows = members.data ?? []
  const active = rows.filter((m) => m.status === 'active' || m.status === 'honorary')
  const households = new Set(rows.map((m) => m.household_id))
  // Counted by household, not by person: dues are a household charge, and a
  // tile that says "9 paid" next to "4 households owing" is comparing apples to pears.
  const paidHouseholds = new Set(
    rows.filter((m) => m.membership_status === 'paid' || m.membership_status === 'waived')
        .map((m) => m.household_id)
  )
  const unpaidHouseholds = new Set(
    rows.filter((m) => m.membership_status !== 'paid' && m.membership_status !== 'waived')
        .map((m) => m.household_id)
  )
  const collected = [...new Map(
    rows.filter((m) => m.amount_paid_cents != null).map((m) => [m.household_id, m.amount_paid_cents ?? 0])
  ).values()].reduce((a, b) => a + b, 0)

  const lastBackup = settings['last_backup_at']
  const backupStale = !lastBackup || Date.now() - new Date(lastBackup).getTime() > 7 * DAY
  const newest = (snapshots.data ?? [])[0]

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Season {termYear}</h1>
          <p className="lede">
            Where the club stands right now. Everything here counts the {termYear} season only.
          </p>
        </div>
        <button className="btn-primary" onClick={() => onGo('members')}>Open the roster</button>
      </div>

      <ErrorBar error={members.error ?? snapshots.error} />

      {!settings['backup_dir'] && (
        <Notice kind="bad" title="No backup folder is set">
          The club records are not being backed up. Open Backups and choose a folder -- it takes a
          few seconds and it is the difference between a bad afternoon and a lost year.
        </Notice>
      )}

      <UpdateNotice compact />

      {settings['backup_dir'] && backupStale && (
        <Notice kind="warn" title="Backups are out of date">
          The last backup was {lastBackup ? fmtDateTime(lastBackup) : 'never taken'}. Open Backups
          and run one now.
        </Notice>
      )}

      <div className="grid grid-3">
        <div className="card stat">
          <span className="k">Members</span>
          <span className="n">{active.length}</span>
          <span className="sub">{households.size} household{households.size === 1 ? '' : 's'}</span>
        </div>
        <div className="card stat">
          <span className="k">Households paid</span>
          <span className="n">{paidHouseholds.size}</span>
          <span className="sub">
            {unpaidHouseholds.size} still owing of {households.size}
          </span>
        </div>
        <div className="card stat">
          <span className="k">Dues collected</span>
          <span className="n">{fmtMoney(collected)}</span>
          <span className="sub">season {termYear}</span>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <h2>Still to collect</h2>
          {rows.length === 0 ? (
            <p className="muted">
              No members yet. The quickest start is to bring in the club's existing spreadsheet.
              <br />
              <button className="btn-link" onClick={() => onGo('import')}>
                Import from a spreadsheet
              </button>
            </p>
          ) : unpaidHouseholds.size === 0 ? (
            <p className="muted">Everyone is paid up for {termYear}. Nothing outstanding.</p>
          ) : (
            <>
              <p className="muted small">
                {unpaidHouseholds.size} household{unpaidHouseholds.size === 1 ? ' has' : 's have'} not
                paid {termYear} dues.
              </p>
              <table>
                <tbody>
                  {[...new Map(rows
                    .filter((m) => m.membership_status !== 'paid' && m.membership_status !== 'waived')
                    .map((m) => [m.household_id, m])).values()]
                    .slice(0, 8)
                    .map((m) => (
                      <tr key={m.household_id}>
                        <td>{m.household_name}</td>
                        <td className="num">
                          {m.membership_status
                            ? <Chip kind="warn">{m.membership_status}</Chip>
                            : <Chip kind="mute">not set up</Chip>}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
              <button className="btn-link" onClick={() => onGo('dues')}>Go to Dues &amp; Renewals</button>
            </>
          )}
        </div>

        <div className="card">
          <h2>Backups</h2>
          {newest ? (
            <>
              <p className="muted small">Most recent verified copy:</p>
              <p className="mono">{newest.file}</p>
              <p className="muted small">{fmtDateTime(newest.takenAt)}</p>
              <p className="muted small">
                {(snapshots.data ?? []).length} copies kept.
              </p>
            </>
          ) : (
            <p className="muted">No backups have been taken yet.</p>
          )}
          <button onClick={() => onGo('backup')}>Open Backups</button>
        </div>
      </div>
    </>
  )
}
