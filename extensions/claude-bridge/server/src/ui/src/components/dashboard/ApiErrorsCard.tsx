import { useEffect, useState } from 'preact/compat'
import { callJson } from '../../services/http'
import { pollWhileShown } from '../../services/shown-poll'
import { createAnswer } from '../../utils/answer'
import { Card, Modal } from '../shared'
import { ApiErrorsDetail } from './ApiErrorsDetail'

interface ErrorCounts {
  total: number
  last24h: number
  lastAt: string | null
}

const errorCounts = createAnswer(() => callJson('dashboard.errors.count') as Promise<ErrorCounts>)

/** Card with API error count + click → modal with timeseries chart and
 *  recent error list. Captures retry log lines from the CLI's terminal
 *  output (server-side regex in session-io). */
export function ApiErrorsCard() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void errorCounts.ask()
    return pollWhileShown(errorCounts.ask, 30_000)
  }, [])

  const { value: counts, failed } = errorCounts.shown.value
  // No answer is not "no errors".
  const total = counts?.total ?? '—'
  const last24h = counts?.last24h ?? 0
  const color = last24h > 50 ? 'var(--accent-red)' : last24h > 0 ? 'var(--accent-yellow)' : 'var(--text-muted)'

  return (
    <>
      <Card>
        <div
          onClick={() => setOpen(true)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            cursor: 'pointer',
          }}
          title={failed ? 'The server did not answer. Click to try again.' : 'Click to open errors chart'}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <i class="fa-solid fa-triangle-exclamation" style={{ color, fontSize: 16 }} />
            <span style={{ fontSize: 13, fontWeight: 560, color: 'var(--text-primary)' }}>API Errors</span>
            {counts?.lastAt && (
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>last {timeAgo(counts.lastAt)}</span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span title="Last 24h" style={{ fontSize: 13, fontWeight: 560, color }}>
              {counts ? last24h : '—'}
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 4 }}>24h</span>
            </span>
            <span title="Total" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {total}
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 4 }}>total</span>
            </span>
          </div>
        </div>
      </Card>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={counts ? `API Errors — ${last24h} in last 24h, ${total} total` : 'API Errors'}
        size="lg"
      >
        <ApiErrorsDetail />
      </Modal>
    </>
  )
}

function timeAgo(iso: string): string {
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return `${sec}s ago`
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`
  return `${Math.floor(sec / 86400)}d ago`
}
