// Usage of this token on its server: totals, a calendar and the models.
import type { JSX } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { aggregateLocal } from '../../../utils/stats-local'
import { PanelError } from '../../ui/PanelError'
import { SectionTabs } from '../shared/SectionTabs'
import { ModelsView } from './ModelsView'
import { OverviewView } from './OverviewView'
import type { Hover } from './stats-format'
import { useStatsOverview, type Range } from './useStatsOverview'

export function StatsPanel(): JSX.Element {
  const [range, setRange] = useState<Range>('all')
  const [tab, setTab] = useState<'overview' | 'models'>('overview')
  const [hover, setHover] = useState<Hover | null>(null)
  const { data, loading, error, retry } = useStatsOverview(range)

  // Local-time aggregation — heatmap, peakHour, longestStreak, activeDays,
  // modelsTimeseries are computed from the raw UTC hourly buckets in the
  // user's browser/webview locale.
  const local = useMemo(() => data ? aggregateLocal(data.hourly, data.dailySessions) : null, [data])

  const weeks = range === '7d' ? 5 : range === '30d' ? 8 : 26

  return (
    <div style="flex:1;display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto">
      <div style="
        width:660px;max-width:100%;background:var(--bg-mantle);border:1px solid var(--bg-surface);
        border-radius:var(--radius-lg);padding:18px;box-shadow:var(--shadow-card);
        font-variant-numeric:tabular-nums;position:relative
      ">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;gap:12px;flex-wrap:wrap">
          <SectionTabs label="Statistics views"
            tabs={[
              { id: 'overview', label: 'Overview', icon: 'fa-calendar' },
              { id: 'models', label: 'Models', icon: 'fa-robot' },
            ]}
            active={tab}
            onSelect={(id) => setTab(id as 'overview' | 'models')}
          />
          <div style="display:flex;gap:6px">
            <RangeBtn active={range === 'all'} onClick={() => setRange('all')}>All</RangeBtn>
            <RangeBtn active={range === '30d'} onClick={() => setRange('30d')}>30d</RangeBtn>
            <RangeBtn active={range === '7d'} onClick={() => setRange('7d')}>7d</RangeBtn>
          </div>
        </div>

        {loading && (
          <div style="padding:40px;text-align:center;color:var(--text-muted);font-size:var(--fs-xs)">Loading…</div>
        )}
        {error && !loading && (
          // A failed load gets the shared "Couldn't load" surface with Retry —
          // the bare one-line error read like a broken panel, not like an
          // unreachable server.
          <PanelError message={error} onRetry={retry} />
        )}

        {data && local && !loading && tab === 'overview' && (
          <OverviewView data={data} local={local} weeks={weeks} onHover={setHover} />
        )}

        {data && local && !loading && tab === 'models' && (
          <ModelsView models={data.models ?? []} timeseries={local.modelsTimeseries} onHover={setHover} />
        )}
      </div>
      {hover && (
        <div
          style={`position:fixed;left:${hover.x}px;top:${hover.y}px;transform:translate(-50%,-100%);background:var(--bg-sidebar);border:1px solid var(--bg-surface);border-radius:var(--radius-xs);padding:4px 10px;font-size:var(--fs-sm);line-height:1.45;color:var(--text-primary);white-space:pre;pointer-events:none;box-shadow:var(--shadow-mini);z-index:9999`}
        >
          {hover.label}
        </div>
      )}
    </div>
  )
}

function RangeBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: any }): JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      style={`
        padding:5px 12px;border-radius:var(--radius-xs);border:none;cursor:pointer;font-size:var(--fs-sm);font-weight:600;
        background:${active ? 'var(--bg-surface)' : 'transparent'};
        color:${active ? 'var(--text-primary)' : 'var(--text-muted)'};
      `}
    >{children}</button>
  )
}
