import { useEffect, useState } from 'preact/compat'
import { callJson } from '../../services/http'
import { createAnswer } from '../../utils/answer'
import { LoadFailed } from '../shared'
import { EngineBadge, asEngine } from './engine'

interface ErrorPoint {
  period: string
  count: number
  connectionRefused: number
  timeouts: number
  rateLimited: number
}

interface ErrorRow {
  timestamp: string
  sessionId: string | null
  userName: string | null
  /** 'claude' | 'codex' (absent from older servers = claude). */
  engine?: string
  errorType: string
  url: string
  attempt: number
  maxAttempts: number
  retryMs: number
  raw: string
}

type Range = 'daily' | 'weekly' | 'monthly'

const errorSeries = createAnswer((range: Range) => {
  const query = range === 'daily' ? { period: 'hour', days: 1 } : { period: 'day', days: range === 'weekly' ? 7 : 30 }
  return callJson('dashboard.errors.timeseries', { query }) as Promise<ErrorPoint[]>
})
const latestErrors = createAnswer(
  () => callJson('dashboard.errors.recent', { query: { limit: 100 } }) as Promise<ErrorRow[]>,
)

/** Errors over time and the latest ones, in the window of the errors card. */
export function ApiErrorsDetail() {
  const [tab, setTab] = useState<Range>('weekly')
  useEffect(() => void errorSeries.ask(tab), [tab])
  useEffect(() => void latestErrors.ask(), [])
  const { value: points, failed } = errorSeries.shown.value
  const { value: recent, failed: recentFailed } = latestErrors.shown.value

  return (
    <div style={{ padding: 14 }}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        {(['daily', 'weekly', 'monthly'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            style={{
              padding: '4px 12px',
              borderRadius: 4,
              border: 'none',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 600,
              background: tab === t ? 'var(--bg-quaternary)' : 'transparent',
              color: tab === t ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {failed ? (
        <LoadFailed what="the errors of this range" retry={() => errorSeries.ask(tab)} />
      ) : points === null ? (
        <div style={{ padding: 20, color: 'var(--text-muted)' }}>Loading…</div>
      ) : points.length === 0 ? (
        <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>
          No errors in this range — clean skies.
        </div>
      ) : (
        <ErrorsBarChart points={points} period={tab === 'daily' ? 'hour' : 'day'} />
      )}

      <div style={{ marginTop: 18 }}>
        <div
          style={{
            fontSize: 11,
            color: 'var(--text-muted)',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            marginBottom: 8,
          }}
        >
          Recent
        </div>
        {recentFailed ? (
          <LoadFailed what="the latest errors" retry={latestErrors.ask} />
        ) : recent === null ? (
          <div style={{ color: 'var(--text-muted)' }}>Loading…</div>
        ) : recent.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>None.</div>
        ) : (
          <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {recent.map((r, i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'auto auto auto 1fr auto',
                  gap: 10,
                  padding: '6px 10px',
                  background: 'var(--bg-tertiary)',
                  borderRadius: 4,
                  fontSize: 11,
                  fontFamily: 'var(--font-mono)',
                }}
              >
                <span style={{ color: 'var(--text-muted)' }}>{new Date(r.timestamp).toLocaleString()}</span>
                <EngineBadge engine={asEngine(r.engine)} />
                <span style={{ color: 'var(--accent-red)', fontWeight: 600 }}>{r.errorType}</span>
                <span
                  style={{
                    color: 'var(--text-secondary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={r.url || r.raw}
                >
                  {r.url || r.raw}
                </span>
                <span style={{ color: 'var(--text-muted)' }}>
                  {r.maxAttempts > 0 ? `attempt ${r.attempt}/${r.maxAttempts} · retry ${r.retryMs}ms` : 'turn failed'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Simple SVG bar chart of error count per period bucket. Buckets are
 *  re-grouped to local timezone using the same logic as UsageChart so
 *  labels match the user's wall clock. */
function ErrorsBarChart({ points, period }: { points: ErrorPoint[]; period: 'hour' | 'day' }) {
  // Convert UTC bucket keys to local-day labels.
  const fmtLabel = (key: string): string => {
    if (period === 'hour') {
      const [d, h] = key.split(' ')
      const dt = new Date(`${d}T${h ?? '00'}:00:00Z`)
      return `${String(dt.getHours()).padStart(2, '0')}:00`
    }
    const dt = new Date(`${key}T00:00:00Z`)
    return `${String(dt.getMonth() + 1).padStart(2, '0')}.${String(dt.getDate()).padStart(2, '0')}`
  }
  const max = Math.max(1, ...points.map((p) => p.count))
  const W = 720,
    H = 200,
    pL = 40,
    pR = 12,
    pT = 10,
    pB = 28
  const cW = W - pL - pR
  const cH = H - pT - pB
  const barW = Math.max(2, cW / points.length - 2)
  const stepX = cW / Math.max(1, points.length)
  const yAt = (v: number) => pT + cH - (v / max) * cH

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', display: 'block' }}>
      {[0, 0.25, 0.5, 0.75, 1].map((t, i) => (
        <g key={i}>
          <line
            x1={pL}
            y1={yAt(max * t)}
            x2={W - pR}
            y2={yAt(max * t)}
            stroke="var(--border-primary)"
            stroke-width="0.5"
            opacity="0.4"
          />
          <text
            x={pL - 6}
            y={yAt(max * t) + 3}
            text-anchor="end"
            font-size="9"
            fill="var(--text-muted)"
            font-family="var(--font-mono)"
          >
            {Math.round(max * t)}
          </text>
        </g>
      ))}
      {points.map((p, i) => {
        const x = pL + i * stepX
        const h = (p.count / max) * cH
        const y = pT + cH - h
        return (
          <g key={i}>
            <rect x={x} y={y} width={barW} height={h} fill="var(--accent-red)" rx="1">
              <title>{`${fmtLabel(p.period)} — ${p.count} errors (CR:${p.connectionRefused}, TO:${p.timeouts}, 429:${p.rateLimited})`}</title>
            </rect>
            {i % Math.max(1, Math.floor(points.length / 8)) === 0 && (
              <text x={x + barW / 2} y={H - 8} text-anchor="middle" font-size="9" fill="var(--text-muted)">
                {fmtLabel(p.period)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}
