import { Strip } from '../shared/Strip'
import { action } from '../shared/controls'
import { signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import { api } from '../../services/api-client'
import { createAnswer } from '../../utils/answer'
import { LoadFailed } from '../shared'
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
const usage = createAnswer((period: UsagePeriod): Promise<TimeSeriesPoint[]> => {
  const query = USAGE_QUERY[period]
  return api.getUserTimeSeries(query.period, query.days)
})

function show(period: UsagePeriod) {
  activePeriod.value = period
  void usage.ask(period)
}

export function UsageChart() {
  useEffect(() => {
    show(activePeriod.value)
  }, [])

  const period = activePeriod.value
  // The server splits every point by engine; the shared filter picks one or
  // sums them, without another request.
  const engine = engineFilter.value
  const { value: points, loading, failed } = usage.shown.value
  const slots = usageSlots(period)
  const series = usageSeries(
    (points ?? []).filter((p) => engine === 'all' || (p.engine ?? 'claude') === engine),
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
        <div class={`${action.group} ${styles.periodTabs}`}>
          <Strip />
          {PERIODS.map((p) => (
            <button key={p.key} class={action.option} aria-pressed={period === p.key} onClick={() => show(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div class={styles.chartArea}>
        {loading ? (
          <div class={styles.loading}>
            <i class="fa-solid fa-spinner fa-spin" />
          </div>
        ) : failed ? (
          <LoadFailed what="usage" retry={() => show(period)} />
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
