import { commandSnapshots, commandOutput } from '../signals/commands'
import { engineAccountsEventAt } from '../signals/engines'
import { getSessionToken } from '../signals/auth'
import * as wire from '@kamin/bridge-contracts/dashboard-wire'
import { WIRE, readWireAnswer, type WireRefusal } from '@kamin/bridge-contracts/wire-versions'
import {
  serverHealth,
  healthCheckedAt,
  serverStats,
  isConnected,
  feedWireRefusal,
  terminalSessions,
  ptySessions,
  cachedAccount,
  accountCheckedAt,
  cachedUsage,
  codexAccountEventAt,
  type PtySessionInfo,
} from '../signals/server'
import { isCodexAccountEvent } from '../components/dashboard/codex-account-model'
import { addRequest, updateRequest, addError, seedErrors } from '../signals/requests'
import type { BridgeEvent, InitData, ExtendedStats, HealthCheck, RequestLogEntry } from '../types'

/** A row of GET /api/dashboard/sessions. */
export interface SessionRow {
  id: string
  userName: string
  tokenId?: string
  engine?: string
  cwd: string
  state: string
  createdAt: string
  lastActivityAt: string
  mcpCallCount: number
  inputCount?: number
  mcpInitialized?: boolean
  mcpLastError?: string | null
  cpuPercent?: number | null
  memBytes?: number | null
  attached?: boolean
  detachedForSec?: number | null
  userMessages?: number
  assistantMessages?: number
  contextTokens?: number
  totalTokens?: number
  engineCosts?: PtySessionInfo['engineCosts']
}

function newRow(st: SessionRow): PtySessionInfo {
  return {
    id: st.id,
    userName: st.userName,
    tokenId: st.tokenId,
    engine: st.engine ?? 'claude',
    cwd: st.cwd || '',
    state: st.state || 'running',
    createdAt: st.createdAt,
    lastActivityAt: st.lastActivityAt,
    mcpCallCount: st.mcpCallCount || 0,
    inputCount: st.inputCount || 0,
    mcpInitialized: st.mcpInitialized,
    mcpLastError: st.mcpLastError,
  }
}

// Live CPU%/RSS, presence and counters from the REST list over the WS row,
// which carries the richer title/model fields.
function mergeRow(p: PtySessionInfo, st: SessionRow): PtySessionInfo {
  return {
    ...p,
    tokenId: st.tokenId ?? p.tokenId,
    engine: st.engine ?? p.engine,
    userName: st.userName ?? p.userName,
    state: st.state ?? p.state,
    lastActivityAt: st.lastActivityAt ?? p.lastActivityAt,
    mcpCallCount: st.mcpCallCount ?? p.mcpCallCount,
    cpuPercent: st.cpuPercent ?? null,
    memBytes: st.memBytes ?? null,
    // The WS snapshot omits presence; only this merge lights "detached".
    attached: st.attached,
    detachedForSec: st.detachedForSec ?? null,
    userMessages: st.userMessages ?? p.userMessages,
    assistantMessages: st.assistantMessages ?? p.assistantMessages,
    contextTokens: st.contextTokens ?? p.contextTokens,
    totalTokens: st.totalTokens ?? p.totalTokens,
    engineCosts: st.engineCosts ?? p.engineCosts,
  }
}

class DashboardWSClient {
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private url = ''
  private generation = 0
  private stopped = true
  /** seq of the last event of this socket; null until its first snapshot. */
  private lastSeq: number | null = null
  /** The event revision the shown session list reflects (WS or REST). */
  private membershipSeq = -1
  private resyncRequested = false
  onReconnect: (() => void) | null = null

  /** Merge the REST session list. A list at least as new as the shown one
   *  also sets the membership: closed sessions go, missing ones come back. */
  reconcileSessions(rows: readonly SessionRow[], revision?: number) {
    const byId = new Map(rows.map((s) => [s.id, s]))
    const merge = (p: PtySessionInfo): PtySessionInfo => {
      const st = byId.get(p.id)
      return st ? mergeRow(p, st) : p
    }
    if (typeof revision !== 'number' || revision < this.membershipSeq) {
      ptySessions.value = ptySessions.value.map(merge)
      return
    }
    this.membershipSeq = revision
    const shown = new Map(ptySessions.value.map((p) => [p.id, p]))
    ptySessions.value = rows.map((st) => {
      const p = shown.get(st.id)
      return p ? mergeRow(p, st) : mergeRow(newRow(st), st)
    })
  }

  connect(url: string) {
    this.disconnect()
    this.url = url
    this.stopped = false
    this.doConnect(this.generation)
  }

  disconnect() {
    this.stopped = true
    this.generation++
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const socket = this.ws
    this.ws = null
    socket?.close()
    this.lastSeq = null
    this.membershipSeq = -1
    isConnected.value = false
    commandSnapshots.value = []
    commandOutput.value = null
  }

  send(msg: wire.DashboardClientFrame) {
    if (this.ws?.readyState === WebSocket.OPEN) wire.sendDashboardFrame(this.ws, msg)
  }

  private doConnect(generation: number) {
    if (this.stopped || generation !== this.generation) return
    try {
      const socket = new WebSocket(this.url)
      this.ws = socket
      // A new socket starts a new numbered stream with its own snapshot.
      this.lastSeq = null
      this.resyncRequested = false
      // Logout/login and retry replacement invalidate every old socket callback.
      const current = () => !this.stopped && generation === this.generation && this.ws === socket
      socket.onopen = () => {
        if (current()) {
          isConnected.value = true
          this.send({ type: 'commands:subscribe', token: getSessionToken(), wire: WIRE.dashboard })
        }
      }
      socket.onclose = () => {
        if (!current()) return
        this.ws = null
        commandSnapshots.value = []
        commandOutput.value = null
        isConnected.value = false
        this.scheduleReconnect(generation)
      }
      socket.onerror = () => {
        if (current()) isConnected.value = false
      }
      socket.onmessage = (e: MessageEvent) => {
        if (!current()) return
        const frame = wire.readDashboardServerFrame(e.data)
        if (!frame) return
        // The feed's wire: the server's own in its snapshot, or its refusal of ours.
        if (frame.type === 'wire-refused') return this.refuseWire(frame.refusal)
        if (frame.type === 'init') {
          const agreed = readWireAnswer('dashboard', frame.wire)
          if (!agreed.ok) return this.refuseWire(agreed.refusal)
        }
        this.handleMessage(frame)
      }
    } catch {
      this.scheduleReconnect(generation)
    }
  }

  /** No wire both sides speak: stop for good and say which side to update. */
  private refuseWire(refusal: WireRefusal) {
    feedWireRefusal.value = refusal
    this.stopped = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    const socket = this.ws
    this.ws = null
    isConnected.value = false
    socket?.close(4002, 'Dashboard wire refused')
  }

  private scheduleReconnect(generation: number) {
    if (this.stopped || generation !== this.generation || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.doConnect(generation)
    }, 3000)
  }

  /** Numbered events: a gap means broadcasts were skipped for this socket, so
   *  the shown list may be wrong; one new snapshot is requested. */
  private trackSeq(msg: BridgeEvent & { seq?: unknown }): number | null {
    const seq = typeof msg.seq === 'number' ? msg.seq : null
    if (msg.type === 'init') {
      this.lastSeq = seq
      this.resyncRequested = false
      // A restarted server counts from 0 again: the snapshot is the reference.
      this.membershipSeq = seq ?? -1
      return seq
    }
    if (seq === null || this.lastSeq === null) return seq
    if (seq !== this.lastSeq + 1 && !this.resyncRequested) {
      this.resyncRequested = true
      this.send({ type: 'dashboard:resync' })
    }
    if (seq > this.lastSeq) this.lastSeq = seq
    return seq
  }

  /** Membership events already contained in the shown list are skipped. */
  private membershipCurrent(seq: number | null): boolean {
    if (seq === null) return true
    if (seq <= this.membershipSeq) return false
    this.membershipSeq = seq
    return true
  }

  private handleMessage(msg: BridgeEvent) {
    const seq = this.trackSeq(msg)
    switch (msg.type) {
      case 'commands:snapshots':
        commandSnapshots.value = msg.data as typeof commandSnapshots.value
        break
      case 'commands:output':
        commandOutput.value = msg.data as typeof commandOutput.value
        break
      case 'init': {
        const d = msg.data as InitData & {
          terminalSessions?: number
          ptySessions?: PtySessionInfo[]
          account?: unknown
          healthCheckedAt?: number
          accountCheckedAt?: number
          usage?: unknown
        }
        serverStats.value = d.stats
        if (d.health) {
          serverHealth.value = d.health
          healthCheckedAt.value = d.healthCheckedAt ? new Date(d.healthCheckedAt) : new Date()
        }
        if (d.account) {
          cachedAccount.value = d.account as any
        }
        if (d.accountCheckedAt) {
          accountCheckedAt.value = new Date(d.accountCheckedAt)
        }
        if (d.usage) {
          cachedUsage.value = d.usage
        }
        if (d.stats?.requestLog) seedErrors(d.stats.requestLog)
        if (typeof d.terminalSessions === 'number') terminalSessions.value = d.terminalSessions
        if (d.ptySessions) ptySessions.value = d.ptySessions
        this.onReconnect?.()
        break
      }
      case 'stats:updated':
        serverStats.value = msg.data as ExtendedStats
        break
      case 'health:updated':
        serverHealth.value = msg.data as HealthCheck
        healthCheckedAt.value = new Date()
        break
      case 'codex:account-updated':
        codexAccountEventAt.value = Date.now()
        engineAccountsEventAt.value++
        break
      case 'claude:account-updated':
      case 'antigravity:account-updated':
        engineAccountsEventAt.value++
        break
      case 'account:updated':
        // The ChatGPT (codex) account shares the event name; it must not
        // replace the cached Claude account.
        if (isCodexAccountEvent(msg.data)) {
          codexAccountEventAt.value = Date.now()
          break
        }
        cachedAccount.value = msg.data as any
        accountCheckedAt.value = new Date()
        break
      case 'usage:updated':
        cachedUsage.value = msg.data
        break
      case 'request:start':
        addRequest(msg.data as RequestLogEntry)
        break
      case 'request:complete': {
        const e = msg.data as RequestLogEntry
        updateRequest(e.id, e)
        if (e.status === 'error') addError(e)
        break
      }
      case 'terminal:sessions': {
        const t = msg.data as { count: number }
        terminalSessions.value = t.count
        break
      }
      case 'session:created': {
        const s = msg.data as {
          sessionId: string
          userName: string
          tokenId?: string
          engine?: string
          cwd: string
          state: string
          createdAt: string
          lastActivityAt: string
          mcpCallCount: number
          inputCount: number
        }
        if (!this.membershipCurrent(seq)) break
        const row: PtySessionInfo = {
          id: s.sessionId,
          userName: s.userName,
          tokenId: s.tokenId,
          engine: s.engine ?? 'claude',
          cwd: s.cwd || '',
          state: s.state || 'running',
          createdAt: s.createdAt,
          lastActivityAt: s.lastActivityAt,
          mcpCallCount: s.mcpCallCount || 0,
          inputCount: s.inputCount || 0,
        }
        // A repeated creation (or one the REST list already added) replaces the row.
        ptySessions.value = ptySessions.value.some((p) => p.id === row.id)
          ? ptySessions.value.map((p) => (p.id === row.id ? { ...p, ...row } : p))
          : [...ptySessions.value, row]
        break
      }
      case 'session:updated': {
        const u = msg.data as {
          sessionId: string
          mcpCallCount?: number
          inputCount?: number
          mcpInitialized?: boolean
          mcpLastError?: string | null
          lastActivityAt?: string
          userMessages?: number
          assistantMessages?: number
          contextTokens?: number
          totalTokens?: number
        }
        ptySessions.value = ptySessions.value.map((p) => {
          if (p.id !== u.sessionId) return p
          const patch: Partial<PtySessionInfo> = {}
          if (u.mcpCallCount !== undefined) patch.mcpCallCount = u.mcpCallCount
          if (u.inputCount !== undefined) patch.inputCount = u.inputCount
          if (u.mcpInitialized !== undefined) patch.mcpInitialized = u.mcpInitialized
          if (u.mcpLastError !== undefined) patch.mcpLastError = u.mcpLastError
          if (u.lastActivityAt) patch.lastActivityAt = u.lastActivityAt
          if (u.userMessages !== undefined) patch.userMessages = u.userMessages
          if (u.assistantMessages !== undefined) patch.assistantMessages = u.assistantMessages
          if (u.contextTokens !== undefined) patch.contextTokens = u.contextTokens
          if (u.totalTokens !== undefined) patch.totalTokens = u.totalTokens
          return { ...p, ...patch }
        })
        break
      }
      case 'session:destroyed': {
        const s = msg.data as { sessionId: string }
        if (!this.membershipCurrent(seq)) break
        ptySessions.value = ptySessions.value.filter((p) => p.id !== s.sessionId)
        break
      }
    }
  }
}

export const wsClient = new DashboardWSClient()
