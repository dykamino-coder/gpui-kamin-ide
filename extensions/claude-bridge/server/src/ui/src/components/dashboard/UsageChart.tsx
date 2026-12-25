import { signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import { api } from '../../services/api-client'
import { createRequestOwner } from '../../utils/latest-request'
import { EngineFilterTabs, engineFilter } from './engine'
import styles from './UsageChart.module.css'
import { UsagePlot } from './UsagePlot'
import {
  PERIODS,
  slotLabel,
  USAGE_QUERY,
  usageSeries,
  usageSlots,
  type TimeSeriesPoint,
  type UsagePeriod,
} from './usage-series'

const activePeriod = signal<UsagePeriod>('daily')
const points = signal<TimeSeriesPoint[]>([])
const loading = signal(false)

// Only the last request publishes its answer and ends the spinner: answers come
// in another order than they were asked for, and "Yearly" stood over the hourly
// answer of an older request (INC-2026-0015).
const requests = createRequestOwner()

async function show(period: UsagePeriod) {
  activePeriod.value = period
  const token = requests.begin()
  const query = USAGE_QUERY[period]
  loading.value = true
  const answer = await api.getUserTimeSeries(query.period, query.days).catch(() => [])
  if (!requests.isCurrent(token)) return
  points.value = answer
  loading.value = false
}

export function UsageChart() {
  useEffect(() => {
    void show(activePeriod.value)
  }, [])

  const period = activePeriod.value
  // The server splits every point by engine; the shared filter picks one or
  // sums them, without another request.
  const engine = engineFilter.value
  const slots = usageSlots(period)
  const series = usageSeries(
    points.value.filter((p) => engine === 'all' || (p.engine ?? 'claude') === engine),
    slots,
  )

  return (
    <div class={styles.container}>
      <div class={styles.header}>
        <div class={styles.titleRow}>
          <i class={`fa-solid fa-chart-line ${styles.titleIcon}`} />
          <span class={styles.title}>Usage</span>
        </div>
        <EngineFilterTabs />
        <div class={styles.periodTabs}>
          {PERIODS.map((p) => (
            <button
              key={p.key}
              class={`${styles.periodTab} ${period === p.key ? styles.active : ''}`}
              onClick={() => void show(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div class={styles.chartArea}>
        {loading.value ? (
          <div class={styles.loading}>
            <i class="fa-solid fa-spinner fa-spin" />
          </div>
        ) : series.length === 0 ? (
          <div class={styles.empty}>
            <span>No usage data</span>
          </div>
        ) : (
          <UsagePlot labels={slots.map((slot) => slotLabel(slot, period))} series={series} />
        )}
      </div>
    </div>
  )
}
