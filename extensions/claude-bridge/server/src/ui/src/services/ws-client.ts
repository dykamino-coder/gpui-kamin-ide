import { commandSnapshots, commandOutput } from '../signals/commands'
import { engineAccountsEventAt } from '../signals/engines'
import { getSessionToken } from '../signals/auth'
import {
  serverHealth,
  healthCheckedAt,
  serverStats,
  isConnected,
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

class DashboardWSClient {
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private url = ''
  private generation = 0
  private stopped = true
  onReconnect: (() => void) | null = null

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
    isConnected.value = false
    commandSnapshots.value = []
    commandOutput.value = null
  }

  send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  private doConnect(generation: number) {
    if (this.stopped || generation !== this.generation) return
    try {
      const socket = new WebSocket(this.url)
      this.ws = socket
      // Logout/login and retry replacement invalidate every old socket callback.
      const current = () => !this.stopped && generation === this.generation && this.ws === socket
      socket.onopen = () => {
        if (current()) {
          isConnected.value = true
          this.send({ type: 'commands:subscribe', token: getSessionToken() })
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
        try {
          this.handleMessage(JSON.parse(e.data))
        } catch {}
      }
    } catch {
      this.scheduleReconnect(generation)
    }
  }

  private scheduleReconnect(generation: number) {
    if (this.stopped || generation !== this.generation || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.doConnect(generation)
    }, 3000)
  }

  private handleMessage(msg: BridgeEvent) {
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
        ptySessions.value = [
          ...ptySessions.value,
          {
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
          },
        ]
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
        ptySessions.value = ptySessions.value.filter((p) => p.id !== s.sessionId)
        break
      }
    }
  }
}

export const wsClient = new DashboardWSClient()
