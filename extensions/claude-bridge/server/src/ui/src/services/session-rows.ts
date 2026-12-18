import type { PtySessionInfo } from '../signals/server'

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

export function newRow(st: SessionRow): PtySessionInfo {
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
export function mergeRow(p: PtySessionInfo, st: SessionRow): PtySessionInfo {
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
