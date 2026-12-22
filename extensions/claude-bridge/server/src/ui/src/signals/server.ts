import type { WireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { signal } from '@preact/signals'
import type { CodexStatus } from '../components/dashboard/codex-account-model'
import type { HealthCheck, ExtendedStats } from '../types'

export interface PtySessionInfo {
  id: string
  userName: string
  /** Stable user identity; older servers may only send the display name. */
  tokenId?: string
  cwd: string
  state: string
  createdAt: string
  lastActivityAt: string
  mcpCallCount: number
  inputCount: number
  mcpInitialized?: boolean
  mcpLastError?: string | null
  sessionTitle?: string | null
  /** 'claude' | 'codex' (absent from older servers = claude). */
  engine?: string
  cliConversationId?: string | null
  conversationId?: string | null
  duplicateSessionIds?: string[]
  // Live transcript counters, refreshed alongside CPU/RSS every 5s.
  userMessages?: number
  assistantMessages?: number
  compactCount?: number
  totalTokens?: number
  contextTokens?: number
  engineCosts?: Record<string, { usd: number; estimated: boolean }>
  model?: string | null
  // Live resource use over the session's process tree (Linux only; merged from
  // the sessions REST endpoint on a 5s poll). null when unknown / non-Linux.
  cpuPercent?: number | null
  memBytes?: number | null
  // Client presence (from the sessions REST merge): false = no client bound,
  // waiting out the detach-grace window before the reaper kills it.
  attached?: boolean
  detachedForSec?: number | null
}

export const serverHealth = signal<HealthCheck | null>(null)
export const healthCheckedAt = signal<Date | null>(null)
export const serverStats = signal<ExtendedStats | null>(null)
export const isConnected = signal(false)
/** The server and this dashboard do not speak one feed wire: why, shown instead of reconnecting. */
export const feedWireRefusal = signal<WireRefusal | null>(null)
export const terminalSessions = signal(0)
export const ptySessions = signal<PtySessionInfo[]>([])
export const serverStatus = signal<{
  chatDisk?: import('@kamin/bridge-contracts/chat-disk').ChatDisk | null
  os?: string
  nodeVersion?: string
  startedAt?: string
  codex?: CodexStatus
} | null>(null)
/** Bumped on every codex `account:updated` push; the ChatGPT card refetches on change. */
export const codexAccountEventAt = signal(0)
