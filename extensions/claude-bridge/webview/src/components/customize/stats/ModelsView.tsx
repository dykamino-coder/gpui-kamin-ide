import type { JSX } from 'preact'
import { localDay } from '../../../utils/stats-local'
import { compactNumber, shortModel } from '@kamin/bridge-contracts/number-format'
import { formatDate, type OnHover } from './stats-format'
import type { ModelTotal } from './useStatsOverview'

interface ModelsViewProps {
  models: ModelTotal[]
  timeseries: Array<{ date: string; series: Record<string, number> }>
  onHover: OnHover
}

/** Models tab — stacked bar chart by day + per-model totals list.
 *  Each model gets a deterministic shade derived from its position in
 *  the totals list (top model = strongest accent-action, tail models =
 *  faded mixes towards bg-surface). */
export function ModelsView({ models, timeseries, onHover }: ModelsViewProps): JSX.Element {
  if (models.length === 0 || timeseries.length === 0) {
    return (
      <div style="padding:30px;text-align:center;color:var(--text-muted);font-size:var(--fs-xs)">
        No model usage recorded yet.
      </div>
    )
  }

  // Color scheme — top model gets full accent, others fade towards bg.
  const colorFor = (idx: number): string => {
    const pct = Math.max(15, 100 - idx * 18)
    return `color-mix(in srgb, var(--accent-action) ${pct}%, var(--bg-surface))`
  }

  // Build stacked bars data
  const W = 600
  const H = 200
  const PAD_L = 50
  const PAD_R = 8
  const PAD_T = 10
  const PAD_B = 24
  const innerW = W - PAD_L - PAD_R
  const innerH = H - PAD_T - PAD_B

  const dayTotals = timeseries.map(d => ({
    date: d.date,
    total: Object.values(d.series).reduce((s, v) => s + v, 0),
    series: d.series,
  }))
  const maxTotal = Math.max(1, ...dayTotals.map(d => d.total))
  // Round max up to a "nice" number for axis ticks
  const niceMax = niceCeil(maxTotal)
  const ticks = [0, niceMax * 0.25, niceMax * 0.5, niceMax * 0.75, niceMax]

  const barW = Math.max(2, innerW / dayTotals.length - 2)
  const stepX = innerW / dayTotals.length

  // X-axis labels — pick ~6 evenly spaced months
  const monthLabels: Array<{ x: number; label: string }> = []
  let lastMonth = -1
  dayTotals.forEach((d, i) => {
    const date = localDay(d.date)
    const m = date.getMonth()
    if (m !== lastMonth && i % Math.max(1, Math.floor(dayTotals.length / 6)) === 0) {
      lastMonth = m
      monthLabels.push({ x: PAD_L + i * stepX + barW / 2, label: formatDate(d.date) })
    }
  })

  return (
    <div>
      <svg width={W} height={H} style="display:block;margin:0 auto">
        {/* Y-axis grid + labels */}
        {ticks.map((t, i) => {
          const y = PAD_T + innerH - (t / niceMax) * innerH
          return (
            <g key={i}>
              <line x1={PAD_L} y1={y} x2={W - PAD_R} y2={y} stroke="var(--bg-surface)" stroke-width="1" />
              <text x={PAD_L - 6} y={y + 3} text-anchor="end" font-size="10" fill="var(--text-muted)" font-family="var(--font-sans)">
                {compactNumber(t)}
              </text>
            </g>
          )
        })}
        {/* Stacked bars */}
        {dayTotals.map((d, i) => {
          let yAcc = 0
          const x = PAD_L + i * stepX
          return (
            <g key={d.date}>
              {models.map((m, mi) => {
                const v = d.series[m.name] ?? 0
                if (v <= 0) return null
                const h = (v / niceMax) * innerH
                const y = PAD_T + innerH - yAcc - h
                yAcc += h
                return (
                  <rect
                    key={m.name}
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    fill={colorFor(mi)}
                    rx="1"
                    style="cursor:pointer"
                    onMouseEnter={(e: any) => {
                      const r = (e.currentTarget as SVGElement).getBoundingClientRect()
                      onHover({
                        x: r.left + r.width / 2,
                        y: r.top - 6,
                        label: `${formatDate(d.date)} · ${shortModel(m.name)} ${compactNumber(v)}`,
                      })
                    }}
                    onMouseLeave={() => onHover(null)}
                  />
                )
              })}
            </g>
          )
        })}
        {/* X-axis labels */}
        {monthLabels.map((l, i) => (
          <text key={i} x={l.x} y={H - 6} text-anchor="middle" font-size="10" fill="var(--text-muted)" font-family="var(--font-sans)">
            {l.label}
          </text>
        ))}
      </svg>

      {/* Legend / per-model totals */}
      <div style="margin-top:16px;display:flex;flex-direction:column;gap:6px">
        {models.map((m, i) => (
          <div key={m.name} style="display:grid;grid-template-columns:auto 1fr auto auto;gap:14px;align-items:center;font-size:var(--fs-sm)">
            <span style="display:inline-flex;align-items:center;gap:8px;color:var(--text-primary)">
              <span style={`width:10px;height:10px;border-radius:2px;background:${colorFor(i)};display:inline-block;flex-shrink:0`} />
              <span style="font-weight:600">{shortModel(m.name)}</span>
            </span>
            <span />
            <span style="color:var(--text-muted);font-variant-numeric:tabular-nums">
              {compactNumber(m.in)} in · {compactNumber(m.out)} out
            </span>
            <span style="color:var(--text-primary);font-weight:700;min-width:50px;text-align:right;font-variant-numeric:tabular-nums">
              {m.pct.toFixed(1)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function niceCeil(n: number): number {
  if (n <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(n)))
  const mul = n / exp
  if (mul <= 1) return 1 * exp
  if (mul <= 2) return 2 * exp
  if (mul <= 5) return 5 * exp
  return 10 * exp
}
