import React, { useEffect, useState, type ReactNode } from 'react'

export function Notice({ kind = 'info', title, children }: {
  kind?: 'info' | 'warn' | 'bad' | 'ok'
  title?: string
  children?: ReactNode
}) {
  return (
    <div className={`notice notice-${kind}`}>
      {title && <strong>{title}</strong>}
      {children}
    </div>
  )
}

export function Chip({ kind = 'mute', children }: {
  kind?: 'ok' | 'warn' | 'bad' | 'mute'
  children: ReactNode
}) {
  return <span className={`chip chip-${kind}`}>{children}</span>
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
}

export function Drawer({ title, subtitle, onClose, footer, children }: {
  title: string
  subtitle?: string
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="drawer" role="dialog" aria-label={title}>
        <div className="drawer-head">
          <h2>{title}</h2>
          {subtitle && <div className="muted small">{subtitle}</div>}
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <div>{children}</div>
    </div>
  )
}

/** Dollars in the box, integer cents in the database. */
export function MoneyInput({ cents, onChange, id }: {
  cents: number
  onChange: (cents: number) => void
  id?: string
}) {
  const [text, setText] = useState((cents / 100).toFixed(2))
  useEffect(() => { setText((cents / 100).toFixed(2)) }, [cents])

  return (
    <input
      id={id}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number.parseFloat(e.target.value.replace(/[^0-9.]/g, ''))
        onChange(Number.isFinite(n) ? Math.round(n * 100) : 0)
      }}
      onBlur={() => setText((cents / 100).toFixed(2))}
    />
  )
}

export const fmtMoney = (cents: number | null | undefined): string =>
  cents == null ? '--' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

export const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return '--'
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US')
}

export const fmtDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '--'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-US')
}

export const fmtBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`

/** Minimal data-loading hook: enough for this app, no dependency needed. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): {
  data: T | null; error: string | null; loading: boolean; reload: () => void
} {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    fn()
      .then((d) => { if (live) { setData(d); setError(null) } })
      .catch((e: Error) => { if (live) setError(e.message) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce])

  return { data, error, loading, reload: () => setNonce((n) => n + 1) }
}

export function ErrorBar({ error }: { error: string | null }) {
  if (!error) return null
  return <Notice kind="bad" title="Something went wrong">{error}</Notice>
}
