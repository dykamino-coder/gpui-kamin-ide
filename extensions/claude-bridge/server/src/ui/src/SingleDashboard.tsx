import { useEffect, useState } from 'preact/compat'
import { signal } from '@preact/signals'
import { StatusCard } from './components/dashboard/StatusCard'
import { ErrorLog } from './components/errors/ErrorLog'
import { TokenSessionsList, TokensStatsGrid } from './components/dashboard/StatsCard'
import { selectedTokenId, selectTokenId } from './signals/ui'
import { Modal } from './components/shared'
import { serverHealth, serverStats, serverStatus, isConnected, ptySessions } from './signals/server'
import { errorLog, clearErrors, capturedLog } from './signals/requests'
import { api } from './services/api-client'
import { wsClient } from './services/ws-client'
import { createPoll, pollAge, type PollState } from './services/dashboard-poll'
import { EngineCards } from './components/dashboard/EngineCards'
import { UsageChart } from './components/dashboard/UsageChart'
import { SpendChart } from './components/dashboard/SpendChart'
import { ApiErrorsCard } from './components/dashboard/ApiErrorsCard'
import { McpUsageReport } from './components/dashboard/McpUsageReport'
import { ActivePtySessions } from './components/dashboard/ActivePtySessions'
import { engineBreakdown, ptyUserKey } from './components/dashboard/pty-groups'

import styles from './SingleDashboard.module.css'

const showHealthModal = signal(false)
const showResponseModal = signal(false)
const showErrorsModal = signal(false)
const selectedTokenSessionCount = signal<number | null>(null)

function SelectedTokenModal() {
  const id = selectedTokenId.value
  const count = selectedTokenSessionCount.value
  const title = id ? (count != null ? `${id} — Sessions (${count})` : `${id} — Sessions`) : 'Sessions'
  return (
    <Modal
      isOpen={!!id}
      onClose={() => {
        selectedTokenSessionCount.value = null
        selectTokenId(null)
      }}
      title={title}
      size="lg"
    >
      {id && (
        <TokenSessionsList
          tokenId={id}
          onCountChange={(n) => {
            selectedTokenSessionCount.value = n
          }}
        />
      )}
    </Modal>
  )
}
const statusPoll = signal<PollState>({ lastSuccessAt: null, error: null })
const sessionsPoll = signal<PollState>({ lastSuccessAt: null, error: null })
const healthRefreshing = signal(false)
const healthPrompt = signal('Say hi briefly (one short sentence)')

function handleHealthRefreshClick() {
  showHealthModal.value = true
}

function handleRunHealthCheck() {
  showHealthModal.value = false
  healthRefreshing.value = true
  api
    .refreshHealth(healthPrompt.value, true)
    .catch(() => {})
    .finally(() => {
      healthRefreshing.value = false
    })
}

export function SingleDashboard() {
  const health = serverHealth.value
  const stats = serverStats.value
  const connected = isConnected.value
  const sessions = ptySessions.value

  const [_tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])
  const liveUptime = (() => {
    if (!stats?.startedAt) return '—'
    const diff = Date.now() - new Date(stats.startedAt).getTime()
    const d = Math.floor(diff / 86400000)
    const h = Math.floor((diff % 86400000) / 3600000)
    const m = Math.floor((diff % 3600000) / 60000)
    const s = Math.floor((diff % 60000) / 1000)
    if (d > 0) return `${d}d ${h}h ${m}m`
    if (h > 0) return `${h}h ${m}m ${s}s`
    if (m > 0) return `${m}m ${s}s`
    return `${s}s`
  })()

  useEffect(() => {
    // One request in flight per data set; a late answer never replaces a newer
    // one, and a failure shows with the age of the last success.
    const fetchStatus = createPoll(
      () => api.getStatus(),
      (data) => {
        serverStatus.value = data as any
      },
      statusPoll,
    )
    // The sessions REST list adds live CPU%/RSS, presence and counters to the
    // WS-driven list, and restores its membership when it is at least as new.
    const refreshSessionStats = createPoll(
      () => api.getSessions(),
      (data) => wsClient.reconcileSessions(data.sessions, data.revision),
      sessionsPoll,
    )
    api
      .getRequests(100)
      .then((entries) => {
        capturedLog.value = entries
      })
      .catch(() => {})
    fetchStatus()
    refreshSessionStats()
    wsClient.onReconnect = () => {
      fetchStatus()
    }
    // Poll server + per-session CPU/RAM every 5s. The server samples on its own
    // 2s background loop, so these endpoint reads just return the latest values.
    const statsTimer = setInterval(() => {
      fetchStatus()
      refreshSessionStats()
    }, 5000)

    api
      .getAuthStatus()
      .then((data) => {
        if (data.loggedIn) {
          if (!serverHealth.value) {
            healthRefreshing.value = true
            api
              .refreshHealth(healthPrompt.value)
              .catch(() => {})
              .finally(() => {
                healthRefreshing.value = false
              })
          }
        }
      })
      .catch(() => {})

    return () => {
      wsClient.onReconnect = null
      clearInterval(statsTimer)
    }
  }, [])

  const sessionsStatus = sessions.length > 0 ? 'ok' : 'warning'
  // Derive a few useful breakdowns from the live PTY session list so the
  // status card carries weight even when a single tab is open.
  const distinctUsers = new Set(sessions.map(ptyUserKey)).size
  const totalInputs = sessions.reduce((acc, s) => acc + (s.userMessages || 0), 0)
  const totalMcpCalls = sessions.reduce((acc, s) => acc + (s.mcpCallCount || 0), 0)
  const lastActivityAt = sessions.reduce<number>((acc, s) => {
    const t = new Date(s.lastActivityAt).getTime()
    return t > acc ? t : acc
  }, 0)
  const lastActivityAgo =
    lastActivityAt > 0
      ? (() => {
          const sec = Math.max(0, Math.round((Date.now() - lastActivityAt) / 1000))
          if (sec < 60) return `${sec}s ago`
          if (sec < 3600) return `${Math.floor(sec / 60)}m ago`
          if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`
          return `${Math.floor(sec / 86400)}d ago`
        })()
      : '—'
  const sessionsItems = [
    {
      label: 'Active Sessions',
      value: engineBreakdown(sessions),
      color: sessions.length > 0 ? 'var(--accent-green)' : 'var(--text-muted)',
    },
    {
      label: 'Active Users',
      value: engineBreakdown(sessions, true),
      color: distinctUsers > 0 ? 'var(--accent-blue)' : 'var(--text-muted)',
    },
    { label: 'User msg', value: String(totalInputs), color: 'var(--text-secondary)' },
    { label: 'MCP Calls', value: String(totalMcpCalls), color: 'var(--text-secondary)' },
    { label: 'Last Activity', value: lastActivityAgo, color: 'var(--text-muted)' },
    (() => {
      const age = pollAge(sessionsPoll.value, Date.now())
      return {
        label: 'Updated',
        value: age.text,
        color: age.stale ? 'var(--accent-red)' : 'var(--text-muted)',
      }
    })(),
  ]

  return (
    <div class={styles.dashboard}>
      <EngineCards />
      {/* Status Cards */}
      <div class={styles.statusRow}>
        <StatusCard
          icon="fa-solid fa-terminal"
          iconColor="var(--accent-blue)"
          title="Sessions"
          status={sessionsStatus}
          items={sessionsItems}
        />
        <StatusCard
          icon="fa-solid fa-server"
          iconColor="var(--accent-green)"
          title="Server"
          status={connected ? 'ok' : 'error'}
          items={(() => {
            const status = serverStatus.value as any
            const dbInfo = status?.db as { type?: string; version?: string | null; sizeBytes?: number } | undefined
            const fmtSize = (n: number): string => {
              if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
              if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
              if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`
              return `${n} B`
            }
            const dbValue = dbInfo
              ? `${dbInfo.type || 'duckdb'}${dbInfo.version ? ` ${dbInfo.version}` : ''}${dbInfo.sizeBytes ? ` · ${fmtSize(dbInfo.sizeBytes)}` : ''}`
              : '—'
            const startedStr = stats?.startedAt ? new Date(stats.startedAt).toLocaleString() : '—'
            return [
              { label: 'Version', value: status?.version || '—', color: 'var(--accent-purple)' },
              {
                label: 'WebSocket',
                value: connected ? 'Connected' : 'Disconnected',
                color: connected ? 'var(--accent-green)' : 'var(--accent-red)',
              },
              { label: 'Started / Uptime', value: `${startedStr} / ${liveUptime}` },
              { label: 'DB', value: dbValue, color: 'var(--accent-blue)' },
              {
                label: 'OS',
                value: (() => {
                  const sys = status?.system as { cpuPercent?: number; memPercent?: number } | undefined
                  const base = status?.os || '—'
                  return sys ? `${base}, CPU ${sys.cpuPercent ?? 0}%, RAM ${sys.memPercent ?? 0}%` : base
                })(),
              },
              { label: 'Node', value: status?.nodeVersion || '—' },
              (() => {
                const age = pollAge(statusPoll.value, Date.now())
                return {
                  label: 'Updated',
                  value: age.text,
                  color: age.stale ? 'var(--accent-red)' : 'var(--text-muted)',
                }
              })(),
            ]
          })()}
        />
      </div>

      <ActivePtySessions sessions={sessions} />

      {/* API Errors — captured from CLI retry log lines via session-io regex. */}
      <ApiErrorsCard />

      {/* Usage Chart — driven by jsonl_events × session_tokens (deleted=0),
          same model as Stats grid below. */}
      <UsageChart />

      {/* Spend — every engine's cost per day, from its registry price table or
          its own reported figure (agy). */}
      <SpendChart />

      {/* Stats grid: "All tokens" first, then one card per user/token */}
      <TokensStatsGrid />
      <McpUsageReport />

      {/* Selected token → modal with session list (titles, counts, download).
          Count is wired up to the modal title via onCountChange so the inner
          subheader is not needed. */}
      <SelectedTokenModal />

      {/* Response Detail Modal */}
      <Modal
        isOpen={showResponseModal.value}
        onClose={() => {
          showResponseModal.value = false
        }}
        title="Health Check Response"
        size="sm"
      >
        <pre
          style={{
            background: 'var(--bg-tertiary)',
            border: '1px solid var(--border-primary)',
            borderRadius: '6px',
            padding: '14px',
            color: 'var(--text-primary)',
            fontFamily: 'var(--font-mono)',
            fontSize: '13px',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            margin: 0,
            lineHeight: '1.5',
          }}
        >
          {health?.testResponse || health?.error || '—'}
        </pre>
      </Modal>

      {/* Errors Modal */}
      <Modal
        isOpen={showErrorsModal.value}
        onClose={() => {
          showErrorsModal.value = false
        }}
        title={`Errors (${errorLog.value.length})`}
        size="lg"
      >
        <ErrorLog
          errors={errorLog.value}
          onClear={() => {
            clearErrors()
            showErrorsModal.value = false
          }}
        />
      </Modal>

      {/* Health Check Modal */}
      <Modal
        isOpen={showHealthModal.value}
        onClose={() => {
          showHealthModal.value = false
        }}
        title="Health Check"
        size="sm"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <label style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            Test prompt (sent to /claude-code/v1/messages)
          </label>
          <textarea
            value={healthPrompt.value}
            onInput={(e) => {
              healthPrompt.value = (e.target as HTMLTextAreaElement).value
            }}
            rows={3}
            style={{
              background: 'var(--bg-tertiary)',
              border: '1px solid var(--border-primary)',
              borderRadius: '6px',
              padding: '10px',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
              fontSize: '13px',
              resize: 'vertical',
            }}
          />
          <button
            onClick={handleRunHealthCheck}
            style={{
              background: 'var(--accent-blue)',
              color: '#fff',
              border: 'none',
              borderRadius: '6px',
              padding: '8px 16px',
              cursor: 'pointer',
              fontWeight: '600',
              fontSize: '13px',
            }}
          >
            <i class="fa-solid fa-play" style={{ marginRight: '6px' }} />
            Run Health Check
          </button>
        </div>
      </Modal>
    </div>
  )
}
