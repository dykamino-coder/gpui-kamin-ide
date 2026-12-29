import { useEffect } from 'preact/compat'
import { signal } from '@preact/signals'
import { StatusRow } from './components/dashboard/StatusRow'
import { TokenSessionsList } from './components/dashboard/TokenSessionsList'
import { TokensStatsGrid } from './components/dashboard/TokensStatsGrid'
import { RightSidebar } from './components/layout/RightSidebar'
import { selectedTokenId, selectTokenId } from './signals/ui'
import { usersInColumn } from './signals/users-column'
import { Modal } from './components/shared'
import { ptySessions, serverStatus, sessionsKnown } from './signals/server'
import { api } from './services/api-client'
import { wsClient } from './services/ws-client'
import { createPoll, type PollState } from './services/dashboard-poll'
import { pollWhileShown } from './services/shown-poll'
import { EngineCards } from './components/dashboard/EngineCards'
import { UsageChart } from './components/dashboard/UsageChart'
import { SpendChart } from './components/dashboard/SpendChart'
import { ApiErrorsCard } from './components/dashboard/ApiErrorsCard'
import { McpUsageReport } from './components/dashboard/McpUsageReport'
import { ActivePtySessions } from './components/dashboard/ActivePtySessions'

import styles from './SingleDashboard.module.css'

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

// One request in flight per data set; a late answer never replaces a newer one,
// and a failure shows with the age of the last success.
const fetchStatus = createPoll(
  () => api.getStatus(),
  (data) => {
    serverStatus.value = data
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

/** Reads the list itself: it changes every few seconds, the page does not. */
const LiveSessions = () => (
  <ActivePtySessions
    sessions={ptySessions.value}
    known={sessionsKnown(sessionsPoll.value)}
    failed={!!sessionsPoll.value.error}
    retry={refreshSessionStats}
  />
)

export function SingleDashboard() {
  useEffect(() => {
    const refresh = () => {
      fetchStatus()
      refreshSessionStats()
    }
    const invalidate = () => {
      fetchStatus.invalidate()
      refreshSessionStats.invalidate()
    }
    // Snapshot sequence numbers can restart at zero. An HTTP response from
    // the previous stream could otherwise outrank every new membership event.
    wsClient.onReconnect = () => {
      invalidate()
      refresh()
    }
    refresh()
    const stopStats = pollWhileShown(refresh, 5000)

    return () => {
      wsClient.onReconnect = null
      stopStats()
      invalidate()
    }
  }, [])

  return (
    <div class={styles.dashboard}>
      <EngineCards />
      <StatusRow status={statusPoll} sessions={sessionsPoll} />
      {!usersInColumn.value && <RightSidebar />}

      <LiveSessions />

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

      {/* Selected token → modal with session list (titles, download); the
          count is in the modal's title. */}
      <SelectedTokenModal />
    </div>
  )
}
