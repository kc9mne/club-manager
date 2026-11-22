import React, { useState } from 'react'

/**
 * A small multi-series line chart, drawn as inline SVG so it prints and lands
 * in a PDF without a canvas or a charting dependency.
 *
 * Colour means one thing in this app: the financial year. The newest year is
 * the brand orange because that is the one being asked about; the two before
 * it step back through blue and teal. Identity is never carried by colour
 * alone -- every series is also named in the legend and labelled at the end of
 * its own line.
 *
 * Palette checked with the data-visualisation validator (lightness band,
 * chroma floor, colour-blind separation, contrast):
 *   #1a9b8f / #2f6fb5 / #da6531 -> all checks pass on a light surface.
 */
export const SERIES_COLORS = ['#1a9b8f', '#2f6fb5', '#da6531']

/** Newest series always takes the last colour, so "this year" is always orange. */
export function colorsFor(count: number): string[] {
  return SERIES_COLORS.slice(Math.max(0, SERIES_COLORS.length - count))
}

export interface Series {
  label: string
  values: number[]
}

export interface LineChartProps {
  series: Series[]
  labels: string[]
  /** Formats a value for the axis and the tooltip. */
  format: (v: number) => string
  height?: number
  title?: string
}

const PAD = { top: 16, right: 64, bottom: 28, left: 70 }

/** A rounded step so the axis reads 0 / 5,000 / 10,000 rather than 4,713. */
function niceStep(range: number, target: number): number {
  if (range <= 0) return 1
  const raw = range / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return step * mag
}

export default function LineChart({ series, labels, format, height = 260, title }: LineChartProps) {
  const [hover, setHover] = useState<number | null>(null)
  const width = 760
  const colors = colorsFor(series.length)

  const all = series.flatMap((s) => s.values)
  const rawMin = Math.min(0, ...all)
  const rawMax = Math.max(0, ...all)
  const step = niceStep(rawMax - rawMin || 1, 4)
  const min = Math.floor(rawMin / step) * step
  const max = Math.ceil(rawMax / step) * step || step

  const plotW = width - PAD.left - PAD.right
  const plotH = height - PAD.top - PAD.bottom
  const x = (i: number) =>
    PAD.left + (labels.length <= 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW)
  const y = (v: number) => PAD.top + plotH - ((v - min) / (max - min || 1)) * plotH

  const ticks: number[] = []
  for (let v = min; v <= max + 1e-9; v += step) ticks.push(v)

  // End-of-line labels collide whenever two series finish at a similar value --
  // which, for the same club a year apart, is most of the time. Nudge them
  // apart so every series is still named on the line itself.
  const MIN_GAP = 13
  const endLabels = series
    .map((s, si) => ({ si, label: s.label, raw: y(s.values.at(-1) ?? 0), y: y(s.values.at(-1) ?? 0) }))
    .sort((a, b) => a.raw - b.raw)
  for (let i = 1; i < endLabels.length; i++) {
    const prev = endLabels[i - 1]!
    const cur = endLabels[i]!
    if (cur.y - prev.y < MIN_GAP) cur.y = prev.y + MIN_GAP
  }
  const labelY = new Map(endLabels.map((e) => [e.si, e.y]))

  return (
    <figure style={{ margin: 0 }}>
      {title && <figcaption className="muted small" style={{ marginBottom: 6 }}>{title}</figcaption>}

      <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img"
           aria-label={title ?? 'Chart'}
           onMouseLeave={() => setHover(null)}
           style={{ display: 'block', maxWidth: '100%' }}>
        {/* recessive grid */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)}
                  stroke={t === 0 ? '#b9b2a5' : '#ece9e3'} strokeWidth={t === 0 ? 1.5 : 1} />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end"
                  fontSize="11" fill="#6b6559">{format(t)}</text>
          </g>
        ))}

        {labels.map((l, i) => (
          <text key={l + i} x={x(i)} y={height - 8} textAnchor="middle"
                fontSize="11" fill="#6b6559">{l}</text>
        ))}

        {/* the column under the cursor */}
        {hover !== null && (
          <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH}
                stroke="#12263b" strokeWidth="1" strokeDasharray="3 3" opacity="0.45" />
        )}

        {series.map((s, si) => {
          const d = s.values
            .map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`)
            .join(' ')
          const lastIndex = s.values.length - 1
          return (
            <g key={s.label}>
              <path d={d} fill="none" stroke={colors[si]} strokeWidth="2"
                    strokeLinejoin="round" strokeLinecap="round" />
              {/* a 2px surface ring keeps overlapping markers legible */}
              {s.values.map((v, i) => (
                <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4}
                        fill={colors[si]} stroke="#fff" strokeWidth="2" />
              ))}
              {lastIndex >= 0 && (() => {
                const ly = labelY.get(si) ?? y(s.values[lastIndex] ?? 0)
                const py = y(s.values[lastIndex] ?? 0)
                return (
                  <>
                    {/* a leader line when the label had to be nudged off its point */}
                    {Math.abs(ly - py) > 2 && (
                      <line x1={x(lastIndex) + 4} y1={py} x2={x(lastIndex) + 9} y2={ly}
                            stroke={colors[si]} strokeWidth="1" opacity="0.6" />
                    )}
                    <text x={x(lastIndex) + 11} y={ly + 4}
                          fontSize="11" fontWeight={600} fill={colors[si]}>{s.label}</text>
                  </>
                )
              })()}
            </g>
          )
        })}

        {/* generous hit targets, one per column */}
        {labels.map((l, i) => (
          <rect key={`hit-${i}`} x={x(i) - plotW / (labels.length * 2 || 1)} y={PAD.top}
                width={plotW / (labels.length || 1)} height={plotH}
                fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>

      {/* legend: present whenever there is more than one series */}
      {series.length > 1 && (
        <div className="row small" style={{ gap: 16, marginTop: 4 }}>
          {series.map((s, si) => (
            <span key={s.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{
                width: 11, height: 11, borderRadius: 2, background: colors[si], display: 'inline-block'
              }} />
              <span className="muted">{s.label}</span>
            </span>
          ))}
        </div>
      )}

      {hover !== null && (
        <div className="small" style={{
          marginTop: 6, padding: '6px 10px', border: '1px solid var(--line)',
          borderRadius: 6, background: '#fff', display: 'inline-block'
        }}>
          <strong>{labels[hover]}</strong>
          {series.map((s, si) => (
            <span key={s.label} style={{ marginLeft: 12 }}>
              <span style={{
                width: 9, height: 9, borderRadius: 2, background: colors[si],
                display: 'inline-block', marginRight: 5
              }} />
              <span className="muted">{s.label}</span>{' '}
              <strong>{format(s.values[hover] ?? 0)}</strong>
            </span>
          ))}
        </div>
      )}
    </figure>
  )
}
