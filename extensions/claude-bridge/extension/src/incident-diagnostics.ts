import { createHmac, randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { RollingLogWriter } from "../../../../src/kamin-host/rolling-log.js"
import type { SafeInvokeBoundary } from './invoke-diagnostics'
import { conversationRef } from './main/ws/conversation-ref'
import { knownFailure, type TransportFailure } from '@kamin/bridge-contracts/transport-failure'
const MAX_TRACKED_TABS = 256
const MAX_TRACKED_RENDERERS = 16
const MAX_COUNTER = 1_000_000_000
const MIN_SAMPLE_INTERVAL_MS = 10_000
const INCIDENT_LOG_MAX_BYTES = 1 * 1024 * 1024
const INCIDENT_LOG_BACKUPS = 3
const TAB_REF_KEY = randomBytes(32)

type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error"
type ConnectionCause = "none" | "auth" | "timeout" | "network" | "session" | "remote-close" | "unknown"
type RendererRole = "chat" | "tools" | "customize" | "unknown"

export interface SafeConnectionTransition {
  event: "connection-transition"
  tabRef: string
  status: ConnectionStatus
  cause: ConnectionCause
  transportFailure?: TransportFailure
  retryAttempt: number
}

/** Отметка о непоместившейся записи. Заведомо короткая: она обязана лечь в
 *  пустое поколение даже тогда, когда исходная запись в него не поместилась. */
export interface SafeRecordDropped {
  event: "record-dropped"
  dropped: SafeConnectionTransition["event"] | SafeRendererSample["event"] | SafeInvokeBoundary['event'] | SafeConversationIdentity["event"]
}

/** INC-2026-0070: every transition of a tab's conversation identity. Raw ids
 *  never enter the log — only `conversationRef` pseudonyms, which match the
 *  Bridge lifecycle journal's refs for the same conversation. */
export type IdentityAction =
  | "bind"              // connection created for a tab; storedRef = id it holds
  | "send-resume"       // session:resume sent with storedRef
  | "send-create"       // session:create sent (tab holds no id)
  | "adopt"             // tab id set to nextRef (reason says why)
  | "hold"              // server reported nextRef but the tab keeps storedRef
  | "resume-not-found"  // server could not find storedRef and started fresh
  | "establish-timeout" // socket open, session never confirmed (count)
  | "rapid-exit"        // resumed session authenticated then exited fast (count)
  | "resume-parked"     // auto-reconnect paused; the user must choose
  | "notice"            // the user was offered a choice
  | "user-new"          // the user chose to start a new conversation
  | "user-retry"        // the user chose to retry the stored conversation
type IdentityReason = "none" | "restored" | "discovered" | "confirmed" | "changed" | "establish" | "rapid-exit" | "not-found"

export interface SafeConversationIdentity {
  event: "conversation-identity"
  tabRef: string
  action: IdentityAction
  storedRef: string | null
  nextRef?: string | null
  reason?: IdentityReason
  count?: number
}

const IDENTITY_ACTIONS = new Set<IdentityAction>([
  "bind", "send-resume", "send-create", "adopt", "hold", "resume-not-found", "establish-timeout",
  "rapid-exit", "resume-parked", "notice", "user-new", "user-retry",
])
const IDENTITY_REASONS = new Set<IdentityReason>(["none", "restored", "discovered", "confirmed", "changed", "establish", "rapid-exit", "not-found"])

function convRef(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? conversationRef(value) : null
}

export interface SafeRendererSample {
  event: "renderer-sample"
  role: RendererRole
  heapMB: number | null
  retainedTabs: number
  retainedEntries: number
  activeEntries: number
  storeWindow: number
  scrollUpMax: number
  windowState: "within-configured-window" | "over-configured-window" | "unknown"
  /** Debug acceptance only (KAMIN_DEBUG_AGENT_RETENTION=1): subagent transcript
   *  retention counters for the INC-2026-0008 gate. Absent otherwise. */
  agentRetention?: { slots: number; storedEntries: number; uuidIndex: number; closedTabSlots: number }
}

function boundedCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0
  return Math.min(MAX_COUNTER, Math.max(0, Math.trunc(value)))
}

function boundedHeap(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null
  return Math.min(MAX_COUNTER, Math.round(value * 10) / 10)
}

function safeStatus(value: unknown): ConnectionStatus {
  if (value === "disconnected" || value === "connecting" || value === "connected" || value === "error") return value
  return "error"
}

function safeRole(value: unknown): RendererRole {
  if (value === "chat" || value === "tools" || value === "customize") return value
  return "unknown"
}

function classifyCause(value: unknown, status: ConnectionStatus, closeCode: unknown): ConnectionCause {
  if (status !== "error" && status !== "disconnected") return "none"
  if (closeCode === 1006 || closeCode === 1012 || closeCode === 1013 || closeCode === 1014) return "network"
  if (typeof closeCode === "number") return "remote-close"
  if (typeof value !== "string" || value.length === 0) return "unknown"
  const text = value.toLowerCase()
  if (text.includes("401") || text.includes("403") || text.includes("auth") || text.includes("token")) return "auth"
  if (text.includes("timeout") || text.includes("timed out")) return "timeout"
  if (text.includes("session")) return "session"
  if (text.includes("closed") || text.includes("close code")) return "remote-close"
  if (text.includes("network") || text.includes("socket") || text.includes("econn") || text.includes("dns")) return "network"
  return "unknown"
}

function tabRef(value: unknown): string {
  const id = typeof value === "string" ? value : "missing"
  return createHmac("sha256", TAB_REF_KEY).update(id).digest("hex").slice(0, 12)
}

export function normalizeConnectionTransition(tabId: unknown, raw: unknown): SafeConnectionTransition {
  const state = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const status = safeStatus(state.status)
  const transportFailure = knownFailure(state.transportFailure)
  return {
    event: "connection-transition",
    tabRef: tabRef(tabId),
    status,
    transportFailure,
    cause: transportFailure ? (transportFailure === 'timeout' ? 'timeout' : 'network') : classifyCause(state.error, status, state.closeCode),
    retryAttempt: boundedCount(state.retryAttempt),
  }
}

export function normalizeRendererSample(raw: unknown): SafeRendererSample {
  const sample = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const windowState = sample.windowState === "within-configured-window" || sample.windowState === "over-configured-window"
    ? sample.windowState
    : "unknown"
  return {
    event: "renderer-sample",
    role: safeRole(sample.role),
    heapMB: boundedHeap(sample.heapMB),
    retainedTabs: boundedCount(sample.retainedTabs),
    retainedEntries: boundedCount(sample.retainedEntries),
    activeEntries: boundedCount(sample.activeEntries),
    storeWindow: boundedCount(sample.storeWindow),
    scrollUpMax: boundedCount(sample.scrollUpMax),
    windowState,
    ...debugAgentRetention(sample.agentRetention),
  }
}

function debugAgentRetention(raw: unknown): Pick<SafeRendererSample, "agentRetention"> {
  if (process.env.KAMIN_DEBUG_AGENT_RETENTION !== "1" || !raw || typeof raw !== "object") return {}
  const r = raw as Record<string, unknown>
  return { agentRetention: {
    slots: boundedCount(r.slots),
    storedEntries: boundedCount(r.storedEntries),
    uuidIndex: boundedCount(r.uuidIndex),
    closedTabSlots: boundedCount(r.closedTabSlots),
  } }
}

export function normalizeConversationIdentity(tabId: unknown, raw: unknown): SafeConversationIdentity | null {
  const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  if (typeof r.action !== "string" || !IDENTITY_ACTIONS.has(r.action as IdentityAction)) return null
  const record: SafeConversationIdentity = {
    event: "conversation-identity",
    tabRef: tabRef(tabId),
    action: r.action as IdentityAction,
    storedRef: convRef(r.stored),
  }
  if ("next" in r) record.nextRef = convRef(r.next)
  if (typeof r.reason === "string" && IDENTITY_REASONS.has(r.reason as IdentityReason)) record.reason = r.reason as IdentityReason
  if (r.count !== undefined) record.count = boundedCount(r.count)
  return record
}

export function formatIncidentLine(record: SafeConnectionTransition | SafeRendererSample | SafeRecordDropped | SafeInvokeBoundary | SafeConversationIdentity): string {
  return `[incident] ${JSON.stringify({
    schema: 1,
    ts: new Date().toISOString(),
    appVersion: process.env.KAMIN_APP_VERSION ?? "unknown",
    processRole: "extension-host",
    pid: process.pid,
    ...record,
  })}`
}

const lastConnectionByTab = new Map<string, string>()
const lastSampleByRole = new Map<RendererRole, number>()
let installed = false
let incidentLog: RollingLogWriter | null = null
let dropMarked = false

/** Ротация обязана проходить МЕЖДУ записями, а не внутри одной.
 *
 *  `write` дозаполняет остаток поколения и лишь потом вращает журнал — верно
 *  для сырого потока, неверно для строки `[incident] <json>`: голова строки
 *  оставалась в `.1`, хвост уходил в новое поколение, и ни один обломок не
 *  разбирался как JSONL (INC-2026-0026). `writeRecord` вращает журнал заранее
 *  и кладёт запись целиком. */
function emit(record: SafeConnectionTransition | SafeRendererSample | SafeInvokeBoundary | SafeConversationIdentity): void {
  const log = incidentLog
  if (!log) return
  if (log.writeRecord(`${formatIncidentLine(record)}\n`)) return
  // Mark only the first dropped record to avoid flooding a failing log.
  if (dropMarked) return
  dropMarked = true
  log.writeRecord(`${formatIncidentLine({ event: "record-dropped", dropped: record.event })}\n`)
}

export function recordInvokeBoundary(record: SafeInvokeBoundary): void { emit(record) }

export function recordConversationIdentity(
  tabId: string,
  fields: { action: IdentityAction; stored: string | null; next?: string | null; reason?: IdentityReason; count?: number },
): void {
  const record = normalizeConversationIdentity(tabId, fields)
  if (record) emit(record)
}

export function recordBridgeOutbound(channel: string, args: unknown[]): void {
  if (channel !== "connection-state-changed") return
  const record = normalizeConnectionTransition(args[0], args[1])
  const signature = `${record.status}:${record.transportFailure ?? record.cause}:${String(record.retryAttempt)}`
  if (lastConnectionByTab.get(record.tabRef) === signature) return
  lastConnectionByTab.set(record.tabRef, signature)
  while (lastConnectionByTab.size > MAX_TRACKED_TABS) {
    const oldest = lastConnectionByTab.keys().next().value
    if (oldest === undefined) break
    lastConnectionByTab.delete(oldest)
  }
  emit(record)
}

export function recordRendererSample(raw: unknown, now = Date.now()): void {
  const record = normalizeRendererSample(raw)
  const last = lastSampleByRole.get(record.role) ?? 0
  if (now - last < MIN_SAMPLE_INTERVAL_MS) return
  lastSampleByRole.set(record.role, now)
  while (lastSampleByRole.size > MAX_TRACKED_RENDERERS) {
    const oldest = lastSampleByRole.keys().next().value
    if (oldest === undefined) break
    lastSampleByRole.delete(oldest)
  }
  emit(record)
}

export function installIncidentDiagnostics(
  logDir: string,
  subscribe: (listener: (sample: unknown) => void) => void,
): void {
  if (installed) return
  installed = true
  dropMarked = false
  try {
    mkdirSync(logDir, { recursive: true })
    incidentLog = new RollingLogWriter(join(logDir, "incident.log"), {
      maxBytes: INCIDENT_LOG_MAX_BYTES,
      backups: INCIDENT_LOG_BACKUPS,
      rotateOnOpen: true,
    })
  } catch { /* diagnostics must never break extension activation */ }
  subscribe((sample) => recordRendererSample(sample))
}
