import { useRef, useState } from 'preact/hooks'
import { nearestIndex, niceScale, smoothPath, type Point } from './chart-scale'
import { compactNumber } from '@kamin/bridge-contracts/number-format'
import styles from './UsageChart.module.css'
import type { UserSeries } from './usage-series'

const W = 720
const H = 200
const LEFT = 40
const RIGHT = W - 12
const TOP = 10
const FLOOR = H - 24

/** What the pointer is over: the slot and the line nearest to it. */
interface Hover {
  slot: number
  user: string
}

function Grid({ ticks, yAt }: { ticks: number[]; yAt: (value: number) => number }) {
  return (
    <>
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={LEFT}
            y1={yAt(t)}
            x2={RIGHT}
            y2={yAt(t)}
            stroke="var(--border-primary)"
            stroke-width="0.5"
            opacity="0.6"
          />
          <text
            x={LEFT - 6}
            y={yAt(t) + 3.5}
            text-anchor="end"
            font-size="9"
            fill="var(--text-muted)"
            font-family="var(--font-mono)"
          >
            {compactNumber(t)}
          </text>
        </g>
      ))}
    </>
  )
}

function Line({ index, color, points, hover }: { index: number; color: string; points: Point[]; hover?: number }) {
  const active = hover !== undefined
  const line = smoothPath(points, FLOOR)
  return (
    <>
      <path
        d={points.length ? `${line} L${points[points.length - 1]!.x},${FLOOR} L${points[0]!.x},${FLOOR} Z` : ''}
        fill={`url(#ug${index})`}
        opacity={active ? 1 : 0.7}
      />
      <path
        d={line}
        fill="none"
        stroke={color}
        stroke-width={active ? 3 : 2}
        stroke-linecap="round"
        stroke-linejoin="round"
        filter={active ? 'url(#lineGlow)' : undefined}
      />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={hover === i ? 5 : 3}
          fill={hover === i ? color : 'var(--bg-secondary)'}
          stroke={color}
          stroke-width={active ? 2 : 1.5}
        />
      ))}
    </>
  )
}

/** The name and the value beside the point, on its left where the right edge is too near. */
function PointLabel({ at, series, value }: { at: Point; series: UserSeries; value: number }) {
  const width = series.userName.length * 6.5 + 40
  const gap = 8
  const x = at.x + gap + width > RIGHT ? at.x - gap - width : at.x + gap
  return (
    <g>
      <rect
        x={x}
        y={at.y - 11}
        width={width}
        height={18}
        rx="4"
        fill="var(--bg-elevated)"
        stroke={series.color}
        stroke-width="0.5"
        opacity="0.95"
      />
      <text x={x + 6} y={at.y + 1} font-size="10" font-weight="600" fill={series.color}>
        {series.userName}
        <tspan fill="var(--text-primary)" font-weight="700" dx="6">
          {value}
        </tspan>
      </text>
    </g>
  )
}

/** One line per person over the slots, and the legend with their totals. */
export function UsagePlot({ labels, series }: { labels: string[]; series: UserSeries[] }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)

  const ticks = niceScale(Math.max(...series.flatMap((s) => s.values), 1))
  const top = ticks[ticks.length - 1]!
  const xs = labels.map((_, i) => LEFT + (labels.length <= 1 ? 0.5 : i / (labels.length - 1)) * (RIGHT - LEFT))
  const yAt = (value: number) => FLOOR - (value / top) * (FLOOR - TOP)
  const lines = series.map((s) => s.values.map((value, i) => ({ x: xs[i]!, y: yAt(value) })))
  const labelStep = Math.max(1, Math.ceil(labels.length / 8))
  const active = hover ? series.findIndex((s) => s.userName === hover.user) : -1

  function onMouseMove(e: MouseEvent) {
    const svg = svgRef.current
    if (!svg || !labels.length || !series.length) return
    const rect = svg.getBoundingClientRect()
    const slot = nearestIndex(xs, (e.clientX - rect.left) * (W / rect.width))
    const y = (e.clientY - rect.top) * (H / rect.height)
    const nearest = nearestIndex(
      lines.map((points) => points[slot]!.y),
      y,
    )
    setHover({ slot, user: series[nearest]!.userName })
  }

  return (
    <div class={styles.chartWrap}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', display: 'block' }}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          {series.map((s, i) => (
            <linearGradient key={i} id={`ug${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={s.color} stop-opacity="0.25" />
              <stop offset="100%" stop-color={s.color} stop-opacity="0" />
            </linearGradient>
          ))}
          <filter id="lineGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <Grid ticks={ticks} yAt={yAt} />
        {labels.map((label, i) =>
          i % labelStep !== 0 && i !== labels.length - 1 ? null : (
            <text key={i} x={xs[i]} y={H - 4} text-anchor="middle" font-size="9" fill="var(--text-muted)">
              {label}
            </text>
          ),
        )}
        {series.map((s, i) => (
          <g
            key={s.userName}
            style={{ transition: 'opacity var(--transition-fast)' }}
            opacity={hover && active !== i ? 0.25 : 1}
          >
            <Line index={i} color={s.color} points={lines[i]!} hover={active === i ? hover!.slot : undefined} />
          </g>
        ))}
        {hover && (
          <line
            x1={xs[hover.slot]}
            y1={TOP}
            x2={xs[hover.slot]}
            y2={FLOOR}
            stroke="var(--text-muted)"
            stroke-width="0.5"
            stroke-dasharray="3,3"
            opacity="0.5"
          />
        )}
        {active >= 0 && (
          <PointLabel
            at={lines[active]![hover!.slot]!}
            series={series[active]!}
            value={series[active]!.values[hover!.slot]!}
          />
        )}
      </svg>

      <div class={styles.legend}>
        {series.map((s, i) => (
          <div key={s.userName} class={styles.legendItem} style={{ opacity: hover && active !== i ? 0.4 : 1 }}>
            <span class={styles.legendDot} style={{ background: s.color }} />
            <span class={styles.legendName}>{s.userName}</span>
            <span class={styles.legendValue}>{compactNumber(s.values.reduce((a, b) => a + b, 0))} tokens</span>
          </div>
        ))}
      </div>
    </div>
  )
}
