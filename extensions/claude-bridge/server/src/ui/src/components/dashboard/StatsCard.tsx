// One statistics card: the counters, the calendar and the models of a user (or
// of everyone) in a range. Memoized: it re-renders only when its own data,
// range or state change.

import { memo } from 'preact/compat'
import type { CardData, StatsRange } from '../../signals/users-stats'
import { Card } from '../shared'
import { ActivityHeatmap } from './ActivityHeatmap'
import { BuildProgress } from './BuildProgress'
import { asEngine, EngineBadge, engineFilter, engineLabel } from './engine'
import { compactNumber, hourLabel, shortModel } from '@kamin/bridge-contracts/number-format'

interface StatsCardProps {
  data: CardData | null
  range: StatsRange
  onRange: (r: StatsRange) => void
  loading: boolean
  error: string | null
  /** Percent of the one-time statistics build, while it runs. */
  building: number | null
}

export const StatsCard = memo(function StatsCard({ data, range, onRange, loading, error, building }: StatsCardProps) {
  const engine = engineFilter.value
  return (
    <Card>
      <div style={{ padding: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <span
            style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}
          >
            Stats
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            {(['all', '30d', '7d'] as StatsRange[]).map((r) => (
              <button
                key={r}
                onClick={() => onRange(r)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 4,
                  border: 'none',
                  cursor: 'pointer',
                  background: r === range ? 'var(--bg-quaternary)' : 'transparent',
                  color: r === range ? 'var(--text-primary)' : 'var(--text-muted)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {r === 'all' ? 'All' : r}
              </button>
            ))}
          </div>
        </div>

        {building != null && !data && <BuildProgress pct={building} />}
        {building == null && loading && !data && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>Loading…</div>
        )}
        {error && !loading && <div style={{ padding: 12, color: 'var(--accent-red)', fontSize: 12 }}>{error}</div>}

        {data && (
          <div style={{ opacity: loading ? 0.6 : 1 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 8, marginBottom: 8 }}>
              <Metric label="Sessions" value={compactNumber(data.sessions)} />
              <Metric label="User msg" value={compactNumber(data.userMessages)} />
              <Metric label="Assistant msg" value={compactNumber(data.assistantMessages)} />
              <Metric label="Session tokens" value={compactNumber(data.totalTokens)} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 8, marginBottom: 14 }}>
              <Metric label="Active days" value={String(data.activeDays)} />
              <Metric label="Longest streak" value={`${data.longestStreak}d`} />
              <Metric label="Peak hour" value={hourLabel(data.peakHour)} />
              <Metric label="Favorite model" value={shortModel(data.favoriteModel)} />
            </div>
            {engine === 'all' && <EngineSplit engines={data.engines} />}

            <ActivityHeatmap days={data.days} range={range} />

            <ModelShares models={data.models} />
          </div>
        )}
      </div>
    </Card>
  )
})

function ModelShares({ models }: { models: CardData['models'] }) {
  if (models.length === 0) return null
  return (
    <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid var(--border-secondary)' }}>
      <div
        style={{
          fontSize: 11,
          color: 'var(--text-muted)',
          textTransform: 'uppercase',
          marginBottom: 6,
          letterSpacing: '0.05em',
        }}
      >
        Models
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {models.map((m) => (
          <div
            key={`${m.engine ?? 'claude'}|${m.name}`}
            style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 12, fontSize: 12 }}
          >
            <span
              style={{
                color: 'var(--text-primary)',
                fontWeight: 600,
                display: 'flex',
                gap: 6,
                alignItems: 'center',
              }}
            >
              {shortModel(m.name)}
              <EngineBadge engine={asEngine(m.engine)} />
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              {compactNumber(m.in)} in · {compactNumber(m.out)} out
            </span>
            <span style={{ color: 'var(--text-primary)', fontWeight: 700, minWidth: 50, textAlign: 'right' }}>
              {m.pct.toFixed(1)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Registered engines' share of the same counters; hidden while one engine has
 *  all the activity (nothing to split). */
function EngineSplit({ engines }: { engines: CardData['engines'] }) {
  const rows = Object.entries(engines ?? {}).flatMap(([engine, v]) => (v ? [{ engine, v }] : []))
  if (rows.length < 2) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14 }}>
      {rows.map(({ engine, v }) => (
        <div
          key={engine}
          title={`${engineLabel(engine)}: a chat continued on the other engine counts under both`}
          style={{ display: 'grid', gridTemplateColumns: '70px 1fr', gap: 8, alignItems: 'center', fontSize: 12 }}
        >
          <EngineBadge engine={engine} />
          <span style={{ color: 'var(--text-muted)' }}>
            {compactNumber(v.sessions)} sessions · {compactNumber(v.userMessages)} user ·{' '}
            {compactNumber(v.assistantMessages)} assistant · {compactNumber(v.inTokens)} in ·{' '}
            {compactNumber(v.outTokens)} out
          </span>
        </div>
      ))}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        background: 'var(--bg-tertiary)',
        border: '1px solid var(--border-secondary)',
        borderRadius: 6,
        padding: '8px 10px',
        minHeight: 56,
      }}
    >
      <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{value}</div>
    </div>
  )
}
