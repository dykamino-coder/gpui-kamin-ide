// The stages of one MCP server start, kept on the server's state, shown in the
// server list and written to its test log: spawn (stdio) → connect (the first
// protocol answer) → revision → tools → register (the Bridge server took the
// tools) → publish (the engine listed them). A failing start names the stage it
// stopped at and the real cause, read from the error and the server's stderr.
import {
  MCP_START_STAGES,
  type McpStartFailure,
  type McpStartStage,
  type McpStartStageName,
} from '@kamin/bridge-contracts/types'
import type { McpServerState, TransportContext } from './transports/context'
import { exposedToolName } from './content-catalog'

type Stage = { -readonly [K in keyof McpStartStage]: McpStartStage[K] }
type Staged = Pick<McpServerState, 'config' | 'startStages'>

const order = (stage: McpStartStageName) => MCP_START_STAGES.indexOf(stage)

function entry(state: Staged, stage: McpStartStageName): Stage | undefined {
  return state.startStages?.find((candidate) => candidate.stage === stage) as Stage | undefined
}

function mark(item: Stage | undefined, outcome: Stage['outcome'], detail?: string, failure?: McpStartFailure): void {
  if (!item) return
  item.outcome = outcome
  item.detail = detail
  item.failure = failure
  item.at = Date.now()
}

/** A new start: every stage pending (spawn skipped without a process), the first one running. */
export function beginStart(state: Staged): void {
  const stdio = !state.config.type || state.config.type === 'stdio'
  state.startStages = MCP_START_STAGES.map((stage) => ({
    stage,
    outcome: stage === 'spawn' && !stdio ? 'skipped' : 'pending',
    at: Date.now(),
  }))
  mark(entry(state, stdio ? 'spawn' : 'connect'), 'running')
}

/** The start got to `stage`: the earlier stages still open passed (the one
 *  just before with `detail`, when given), and `stage` runs. */
export function reachStage(state: Staged, stage: McpStartStageName, detail?: string): void {
  if (!state.startStages) return
  for (const item of state.startStages as Stage[]) {
    if (order(item.stage) >= order(stage) || (item.outcome !== 'running' && item.outcome !== 'pending')) continue
    mark(item, 'ok', order(item.stage) === order(stage) - 1 && detail !== undefined ? detail : item.detail)
  }
  const target = entry(state, stage)
  if (target?.outcome === 'pending') mark(target, 'running')
}

const MISSING_MODULE = /Cannot find (module|package)|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|No module named/
const NETWORK = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']

/** The class and text of the real cause of a failed start. */
export function startFailure(state: McpServerState, error: unknown, stage: McpStartStageName): { failure: McpStartFailure; detail: string } {
  const message = error instanceof Error ? error.message : String(error)
  const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined
  const code = (error as { code?: string } | undefined)?.code ?? cause?.code
  const stderr = state.stderrTail ?? []
  const missing = [state.permanentFailure, ...stderr].find((line) => line && MISSING_MODULE.test(line))
  const lastLine = stderr.at(-1)?.trim()
  if (state.revisionRefusal) return { failure: 'revision', detail: state.revisionRefusal.message }
  if (missing) return { failure: 'missing-module', detail: `${message}: ${missing.trim()}` }
  if (stage === 'spawn' && code === 'ENOENT') return { failure: 'command-not-found', detail: `${state.config.command ?? 'command'} was not found (${message})` }
  if (/timeout|timed out/i.test(message) || (error instanceof Error && error.name === 'TimeoutError')) return { failure: 'timeout', detail: message }
  if (/\b40[13]\b|OAuth|authoriz/i.test(message)) return { failure: 'auth', detail: message }
  if (/exited/i.test(message)) return { failure: 'exit', detail: lastLine ? `${message}; stderr: ${lastLine}` : message }
  if (code && NETWORK.includes(code)) return { failure: 'network', detail: `${message} (${code})` }
  if (/^HTTP \d{3}\b/.test(message) || typeof (error as { status?: unknown })?.status === 'number') return { failure: 'protocol', detail: message }
  return { failure: 'error', detail: lastLine && stage !== 'tools' ? `${message}; stderr: ${lastLine}` : message }
}

/** A connect error with the fields transports attach (code, host, syscall,
 *  TLS code…), so the log shows more than Node's bare "fetch failed". */
export function connectErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const cause = (error as { cause?: any } | undefined)?.cause
  const extras: string[] = []
  if (cause?.code) extras.push(`code=${cause.code}`)
  if (cause?.errno && cause.errno !== cause?.code) extras.push(`errno=${cause.errno}`)
  if (cause?.hostname) extras.push(`host=${cause.hostname}`)
  if (cause?.syscall) extras.push(`syscall=${cause.syscall}`)
  if (cause?.address) extras.push(`addr=${cause.address}`)
  if (cause?.port) extras.push(`port=${cause.port}`)
  if (cause instanceof Error && cause.message && !message.includes(cause.message)) extras.push(`cause="${cause.message}"`)
  return extras.length ? `${message} [${extras.join(' · ')}]` : message
}

/** One line per stage, for the test log and the copied diagnostics. */
export function describeStages(stages: readonly McpStartStage[] | undefined): string {
  return (stages ?? [])
    .map((item) => `${item.stage} ${item.outcome}${item.failure ? ` (${item.failure})` : ''}${item.detail ? ` — ${item.detail}` : ''}`)
    .join('; ')
}

/** The end of a start: the tools stage passes with its count, or the running
 *  stage fails with the real cause; the stages go to the test log. Returns the
 *  error text the server list shows ("<stage> failed: <cause>"). */
export function endStart(ctx: TransportContext, id: string, error?: unknown): string | undefined {
  const state = ctx.servers.get(id)
  if (!state?.startStages) return undefined
  let shown: string | undefined
  if (error === undefined) {
    reachStage(state, 'register', state.tools.length ? `${state.tools.length} tools` : 'the server lists no tools')
    refreshBridgeStages(ctx.servers)
  } else {
    const running = state.startStages.find((item) => item.outcome === 'running')
      ?? state.startStages.find((item) => item.outcome === 'pending')
    if (running) {
      const { failure, detail } = startFailure(state, error, running.stage)
      mark(entry(state, running.stage), 'failed', detail, failure)
      shown = `${running.stage} failed: ${detail}`
    }
  }
  ctx.appendLog(id, error === undefined ? 'info' : 'error', `[stages] ${describeStages(state.startStages)}`)
  return shown
}

type CatalogStage = 'sent' | 'registered' | 'published'
/** Per tab: the exposed tool names last sent to the Bridge server, taken by it, and listed by its engine. */
const bridgeCatalogs = new WeakMap<Map<string, McpServerState>, Map<string, Record<CatalogStage, Set<string>>>>()

/** A tab's catalog moved: sent by this host, taken by the Bridge server
 *  (`mcp:external-tools` registered) or listed by the engine (published). */
export function noteBridgeCatalog(servers: Map<string, McpServerState>, tabId: string, stage: CatalogStage, tools: readonly string[]): void {
  let tabs = bridgeCatalogs.get(servers)
  if (!tabs) bridgeCatalogs.set(servers, (tabs = new Map()))
  let tab = tabs.get(tabId)
  if (!tab) tabs.set(tabId, (tab = { sent: new Set(), registered: new Set(), published: new Set() }))
  tab[stage] = new Set(tools)
  // A new snapshot replaces what the server took and listed before it.
  if (stage === 'sent') tab.registered = new Set([...tab.registered].filter((name) => tab!.sent.has(name)))
  refreshBridgeStages(servers)
}

/** A closed tab no longer counts. */
export function forgetBridgeTab(servers: Map<string, McpServerState>, tabId: string): void {
  bridgeCatalogs.get(servers)?.delete(tabId)
  refreshBridgeStages(servers)
}

/** The register and publish stages of every connected server, from the tabs' catalogs. */
export function refreshBridgeStages(servers: Map<string, McpServerState>): void {
  const tabs = [...(bridgeCatalogs.get(servers)?.values() ?? [])]
  for (const state of servers.values()) {
    const register = entry(state, 'register')
    const publish = entry(state, 'publish')
    // Only a start that got past its tool list registers anything.
    if (!register || !publish || state.status !== 'connected' || register.outcome === 'pending') continue
    const names = state.tools.map((raw) => exposedToolName(state, raw))
    if (!names.length) {
      mark(register, 'skipped', 'no tools to register')
      mark(publish, 'skipped', 'no tools to publish')
      continue
    }
    const count = (stage: CatalogStage) => tabs.filter((tab) => names.every((name) => tab[stage].has(name))).length
    const [sent, registered, published] = [count('sent'), count('registered'), count('published')]
    if (registered) mark(register, 'ok', `taken by the Bridge server in ${registered} of ${Math.max(sent, registered)} sessions`)
    else if (sent) mark(register, 'running', `sent to ${sent} sessions; not confirmed by the Bridge server`)
    else mark(register, 'running', 'no Bridge session has started yet')
    if (published) mark(publish, 'ok', `listed by the engine in ${published} sessions`)
    else mark(publish, registered ? 'running' : 'pending', registered ? 'the engine has not listed the tools yet' : undefined)
  }
}