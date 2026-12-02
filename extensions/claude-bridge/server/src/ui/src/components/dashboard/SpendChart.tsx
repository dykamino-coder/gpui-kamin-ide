// Spend: what every engine cost over the last days — one card per engine of the
// registry (amount, share, where the amount comes from) and one stacked bar per
// local day. Amounts are the server's (/api/dashboard/costs): an engine's own
// reported figure where it sent one (agy), else its registry price table.

import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api, type CostSeries } from '../../services/api-client'
import { createRequestOwner } from '../../utils/latest-request'
import { formatTokens } from '../../utils/formatters'
import { dashboardEngines } from '../../signals/engines'
import { spendNote } from '../layout/user-engine-lines'
import { EngineIcon } from './EngineCards'
import { engineFilter } from './engine'
import { formatUsd, spendCards, spendDays, usdTicks } from './spend-model'
import chart from './UsageChart.module.css'
import styles from './SpendChart.module.css'

const PERIODS = [7, 30, 90] as const
type Period = (typeof PERIODS)[number]

const period = signal<Period>(30)
const series = signal<CostSeries | null>(null)
const loading = signal(false)
const hoverDay = signal<number | null>(null)
const requests = createRequestOwner()

async function load(days: Period): Promise<void> {
  const token = requests.begin()
  loading.value = true
  try {
    const data = await api.getCosts(days)
    if (requests.isCurrent(token)) series.value = data
  } catch {
    if (requests.isCurrent(token)) series.value = null
  }
  if (requests.isCurrent(token)) loading.value = false
}

/** Drawn at the width it is shown at: axis text keeps its size on a phone. */
const MIN_W = 280
/** The usage chart's column (UsageChart.module.css .chartWrap). */
const MAX_W = 680
const H = 180
const PAD = { l: 48, r: 8, t: 8, b: 22 }

export function SpendChart() {
  useEffect(() => {
    void load(period.value)
  }, [])
  const wrap = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(720)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) =>
      setW(Math.min(MAX_W, Math.max(MIN_W, Math.round(entry!.contentRect.width)))),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const engines = dashboardEngines.value
  const filter = engineFilter.value
  const data = series.value
  const cards = spendCards(data, engines, filter)
  const color = (id: string) => engines.find((e) => e.id === id)?.color ?? 'var(--accent-blue)'
  const name = (id: string) => engines.find((e) => e.id === id)?.displayName ?? id
  const days = spendDays(
    data && filter !== 'all' ? { ...data, hours: data.hours.filter((h) => h.engine === filter) } : data,
    engines.map((e) => e.id),
    period.value,
  )
  const ticks = usdTicks(Math.max(0, ...days.map((d) => d.total)))
  const top = ticks[ticks.length - 1]!
  const cw = W - PAD.l - PAD.r
  const ch = H - PAD.t - PAD.b
  const slot = cw / days.length
  const bar = Math.max(2, Math.min(18, slot * 0.7))
  // One date label per ~72 px.
  const labelEvery = Math.ceil(days.length / Math.max(2, Math.floor(cw / 72)))
  const hover = hoverDay.value === null ? null : days[hoverDay.value]
  const empty = !loading.value && days.every((d) => d.total === 0)

  return (
    <div class={chart.container}>
      <div class={chart.header}>
        <div class={chart.titleRow}>
          <i class={`fa-solid fa-sack-dollar ${chart.titleIcon}`} />
          <span class={chart.title}>Spend</span>
        </div>
        <div class={chart.periodTabs}>
          {PERIODS.map((p) => (
            <button
              key={p}
              class={`${chart.periodTab} ${period.value === p ? chart.active : ''}`}
              onClick={() => {
                period.value = p
                hoverDay.value = null
                void load(p)
              }}
            >
              {p} days
            </button>
          ))}
        </div>
      </div>

      {data && !data.ready && (
        <div class={chart.empty} role="status">
          Preparing statistics… {data.building ?? 0}%
        </div>
      )}

      <div class={styles.cards}>
        {cards.map((c) => {
          const engine = engines.find((e) => e.id === c.id)!
          return (
            <div
              key={c.id}
              class={styles.card}
              title={spendNote(c.id, c.spend)}
              style={{ '--engine': c.color } as Record<string, string>}
            >
              <div class={styles.cardHead}>
                <span class={styles.cardIcon}>
                  <EngineIcon engine={engine} size={14} />
                </span>
                <span class={styles.cardName}>{c.name}</span>
              </div>
              <div class={styles.amount}>{formatUsd(c.spend.usd)}</div>
              <div class={styles.share} aria-hidden="true">
                <span style={{ width: `${Math.round(c.share * 100)}%` }} />
              </div>
              <div class={styles.caption}>{c.caption}</div>
              {c.spend.unpricedTokens > 0 && (
                <div class={styles.caption}>+ {formatTokens(c.spend.unpricedTokens)} tokens without a price</div>
              )}
            </div>
          )
        })}
      </div>

      <div class={chart.chartArea} style={{ minHeight: 0 }} ref={wrap}>
        {loading.value && !data ? (
          <div class={chart.loading}>
            <i class="fa-solid fa-spinner fa-spin" />
          </div>
        ) : empty ? (
          <div class={chart.empty}>No spend in the last {period.value} days</div>
        ) : (
          <div class={chart.chartWrap} style={{ position: 'relative' }}>
            <svg
              viewBox={`0 0 ${W} ${H}`}
              width={W}
              height={H}
              style={{ display: 'block' }}
              role="img"
              aria-label={`Spend per day over the last ${period.value} days`}
              onMouseLeave={() => {
                hoverDay.value = null
              }}
            >
              {ticks.map((t) => {
                const y = PAD.t + ch - (t / top) * ch
                return (
                  <g key={t}>
                    <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} class={styles.grid} />
                    <text x={PAD.l - 6} y={y + 3} class={styles.axis} text-anchor="end">
                      {formatUsd(t)}
                    </text>
                  </g>
                )
              })}
              {days.map((d, i) => {
                const x = PAD.l + i * slot + (slot - bar) / 2
                let y = PAD.t + ch
                return (
                  <g
                    key={d.key}
                    onMouseEnter={() => {
                      hoverDay.value = i
                    }}
                  >
                    <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={ch} fill="transparent" />
                    {d.parts.map((p) => {
                      const h = (p.usd / top) * ch
                      y -= h
                      return (
                        <rect
                          key={p.engine}
                          x={x}
                          y={y}
                          width={bar}
                          height={Math.max(h, p.usd > 0 ? 1 : 0)}
                          rx={1.5}
                          fill={color(p.engine)}
                          opacity={hoverDay.value === null || hoverDay.value === i ? 1 : 0.45}
                        />
                      )
                    })}
                    {i % labelEvery === 0 && (
                      <text x={PAD.l + i * slot + slot / 2} y={H - 6} class={styles.axis} text-anchor="middle">
                        {d.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>
            {hover && (
              <div
                class={chart.tooltip}
                style={{
                  top: 0,
                  left: `${Math.min(70, ((PAD.l + (hoverDay.value! + 0.5) * slot) / W) * 100)}%`,
                }}
              >
                <div class={chart.tooltipPeriod}>
                  {hover.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                </div>
                {hover.parts.length === 0 && <div class={chart.tooltipRow}>No spend</div>}
                {hover.parts.map((p) => (
                  <div key={p.engine} class={chart.tooltipRow}>
                    <span class={chart.tooltipDot} style={{ background: color(p.engine) }} />
                    {name(p.engine)}
                    <span class={chart.tooltipValue}>{formatUsd(p.usd)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
