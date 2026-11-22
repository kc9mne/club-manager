import React, { useState } from 'react'
import { api, type ImportPlan } from '../api.ts'
import { Chip, ErrorBar, Field, Notice } from '../components/ui.tsx'

const STEPS = ['Choose the file', 'Check what will happen', 'Done'] as const

const FIELD_LABELS: Array<[string, string]> = [
  ['first_name', 'First name'],
  ['last_name', 'Last name'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['member_number', 'Member number'],
  ['nfaa_number', 'NFAA number'],
  ['household_name', 'Household / family'],
  ['address1', 'Address'],
  ['city', 'City'],
  ['state', 'State'],
  ['postal_code', 'ZIP'],
  ['joined_on', 'Joined'],
  ['date_of_birth', 'Date of birth'],
  ['status', 'Status'],
  ['notes', 'Notes']
]

export default function ImportWizard({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0)
  const [fileName, setFileName] = useState('')
  const [csv, setCsv] = useState('')
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [result, setResult] = useState<{ created: number; skipped: number; householdsCreated: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const pickFile = async () => {
    setError(null)
    const picked = await window.bfm.chooseCsv()
    if (!picked) return
    setBusy(true)
    try {
      setFileName(picked.path)
      setCsv(picked.text)
      const p = await api.importPlan(picked.text)
      setPlan(p)
      setMapping(p.mapping)
      setStep(1)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const remap = async (field: string, column: string) => {
    const next = { ...mapping }
    if (column) next[field] = column
    else delete next[field]
    setMapping(next)
    setBusy(true)
    try {
      setPlan(await api.importPlan(csv, next))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await api.importApply(csv, mapping))
      setStep(2)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const problems = (plan?.rows ?? []).filter((r) => r.issues.length > 0)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Import from a spreadsheet</h1>
          <p className="lede">
            Bring the club's existing member list in. Nothing is saved until you have seen exactly
            what will happen and said so.
          </p>
        </div>
      </div>

      <div className="steps">
        {STEPS.map((s, i) => (
          <div key={s} className={`step ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`}>
            <span className="dot">{i < step ? '✓' : i + 1}</span>{s}
          </div>
        ))}
      </div>

      <ErrorBar error={error} />

      {step === 0 && (
        <div className="card">
          <h2>Save the spreadsheet as a CSV first</h2>
          <p className="muted">
            In Excel or Google Sheets choose <strong>File → Save As</strong> (or Download) and pick
            <strong> CSV</strong>. Then choose that file here.
          </p>
          <p className="muted small">
            The first row should be the column headings, one member per row after that.
          </p>
          <button className="btn-primary" disabled={busy} onClick={() => void pickFile()}>
            {busy ? 'Reading...' : 'Choose a CSV file'}
          </button>
        </div>
      )}

      {step === 1 && plan && (
        <>
          <div className="card">
            <h2>Which column is which?</h2>
            <p className="muted small">
              Read from <span className="mono">{fileName}</span> -- {plan.summary.total} rows.
              We guessed the columns below; correct anything that looks wrong.
            </p>
            <div className="grid grid-3">
              {FIELD_LABELS.map(([field, label]) => (
                <Field key={field} label={label}>
                  <select value={mapping[field] ?? ''} onChange={(e) => void remap(field, e.target.value)}>
                    <option value="">-- not in this file --</option>
                    {plan.columns.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
              ))}
            </div>
          </div>

          <div className="card">
            <h2>What will happen</h2>
            <div className="grid grid-3" style={{ marginBottom: 14 }}>
              <div className="stat">
                <span className="k">Members added</span>
                <span className="n">{plan.summary.willCreate}</span>
              </div>
              <div className="stat">
                <span className="k">Rows skipped</span>
                <span className="n">{plan.summary.willSkip}</span>
              </div>
              <div className="stat">
                <span className="k">Households created</span>
                <span className="n">{plan.summary.newHouseholds}</span>
              </div>
            </div>

            {!mapping['household_name'] && (
              <Notice kind="info" title="Each person will get their own household">
                No family or household column was chosen, so everyone comes in separately. That is
                deliberate -- guessing families from surnames or addresses puts the wrong people on
                one membership. You can group them afterwards on the Members screen.
              </Notice>
            )}

            {problems.length > 0 && (
              <>
                <h3>{problems.length} row{problems.length === 1 ? '' : 's'} need a look</h3>
                <div className="table-wrap" style={{ maxHeight: '34vh' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 60 }}>Row</th>
                        <th style={{ width: 90 }}>Action</th>
                        <th>What we found</th>
                      </tr>
                    </thead>
                    <tbody>
                      {problems.map((r) => (
                        <tr key={r.line}>
                          <td className="mono">{r.line}</td>
                          <td>
                            {r.action === 'skip'
                              ? <Chip kind="bad">skip</Chip>
                              : <Chip kind="warn">import</Chip>}
                          </td>
                          <td className="small">{r.issues.join(' ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {plan.summary.willSkip > 0 && (
              <Notice kind="warn" title="Skipped rows are left behind entirely">
                Fix them in the spreadsheet and import it again -- already-imported people will be
                flagged as duplicates rather than doubled up.
              </Notice>
            )}

            <div className="row" style={{ marginTop: 16 }}>
              <button onClick={() => { setStep(0); setPlan(null) }}>Choose a different file</button>
              <div className="spacer" />
              <button className="btn-accent" disabled={busy || plan.summary.willCreate === 0}
                      onClick={() => void apply()}>
                {busy ? 'Importing...' : `Import ${plan.summary.willCreate} member${plan.summary.willCreate === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </>
      )}

      {step === 2 && result && (
        <div className="card">
          <Notice kind="ok" title="Import finished">
            {result.created} member{result.created === 1 ? '' : 's'} added
            across {result.householdsCreated} new household{result.householdsCreated === 1 ? '' : 's'}.
            {result.skipped > 0 && ` ${result.skipped} row${result.skipped === 1 ? ' was' : 's were'} skipped.`}
          </Notice>
          <p className="muted small">
            Every one of these is in the activity log, so the whole import can be traced later.
          </p>
          <div className="row">
            <button className="btn-primary" onClick={onDone}>See the roster</button>
            <button onClick={() => { setStep(0); setPlan(null); setResult(null); setCsv('') }}>
              Import another file
            </button>
          </div>
        </div>
      )}
    </>
  )
}
