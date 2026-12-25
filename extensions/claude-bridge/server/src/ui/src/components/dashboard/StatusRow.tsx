// The Sessions and Server cards. Their ages and the uptime change every second,
// so they tick here and not in the page: a tick there drew every chart again.
import { useEffect, useState } from 'preact/compat'
import type { Signal } from '@preact/signals'
import { StatusCard } from './StatusCard'
import { formatDiskSize, storageItems } from './chat-disk'
import { engineBreakdown, ptyUserKey } from './pty-groups'
import {
  feedWireRefusal,
  isConnected,
  ptySessions,
  serverStartedAt,
  serverStatus,
  sessionsKnown,
} from '../../signals/server'
import { pollAge, type PollState } from '../../services/dashboard-poll'
import { formatUptime } from '../../utils/formatters'
import styles from '../../SingleDashboard.module.css'

interface Props {
  /** The last answers of the two polls the cards show. */
  status: Signal<PollState>
  sessions: Signal<PollState>
}

export function StatusRow({ status: statusPoll, sessions: sessionsPoll }: Props) {
  const startedAt = serverStartedAt.value
  const connected = isConnected.value
  const sessions = ptySessions.value
  const [_tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])
  const liveUptime = startedAt ? formatUptime(Date.now() - new Date(startedAt).getTime()) : '—'

  const known = sessionsKnown(sessionsPoll.value)
  const sessionsStatus = !known ? 'error' : sessions.length > 0 ? 'ok' : 'warning'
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
      value: known ? engineBreakdown(sessions) : '—',
      color: sessions.length > 0 ? 'var(--accent-green)' : 'var(--text-muted)',
    },
    {
      label: 'Active Users',
      value: known ? engineBreakdown(sessions, true) : '—',
      color: distinctUsers > 0 ? 'var(--accent-blue)' : 'var(--text-muted)',
    },
    { label: 'User msg', value: known ? String(totalInputs) : '—', color: 'var(--text-secondary)' },
    { label: 'MCP Calls', value: known ? String(totalMcpCalls) : '—', color: 'var(--text-secondary)' },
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
          const dbValue = dbInfo
            ? `${dbInfo.type || 'duckdb'}${dbInfo.version ? ` ${dbInfo.version}` : ''}${dbInfo.sizeBytes ? ` · ${formatDiskSize(dbInfo.sizeBytes)}` : ''}`
            : '—'
          const startedStr = startedAt ? new Date(startedAt).toLocaleString() : '—'
          return [
            { label: 'Version', value: status?.version || '—', color: 'var(--accent-purple)' },
            {
              label: 'WebSocket',
              value: feedWireRefusal.value?.message ?? (connected ? 'Connected' : 'Disconnected'),
              color: connected ? 'var(--accent-green)' : 'var(--accent-red)',
            },
            { label: 'Started / Uptime', value: `${startedStr} / ${liveUptime}` },
            { label: 'DB', value: dbValue, color: 'var(--accent-blue)' },
            ...storageItems(serverStatus.value?.chatDisk),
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
  )
}
