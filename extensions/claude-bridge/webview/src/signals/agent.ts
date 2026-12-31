// Agent engine state for the chat's menus: the registered engines as the
// server describes them, each engine's model list and sign-in state, and the
// user's main agent. Nothing here names an engine: the server's registry
// (agent:preferences `engines`) is the one list, KNOWN_ENGINES only stands in
// for a server that does not send it yet.
import { batch, computed, signal } from '@preact/signals'
import { registrySupport } from '@kamin/bridge-contracts/agent-preferences'
import { reconnectNonce } from './connection'
import { CLAUDE_MODELS } from '@kamin/bridge-client/composer'
import { lastModelNames, rememberModelNames, withPastNames } from './model-names'
export { keepModelNames, lastModelNames, type NamedModel, type ModelNames } from './model-names'
import {
  isAgentEngine,
  KNOWN_ENGINES,
  LEGACY_ENGINE,
  LEGACY_MODEL_REQUESTS,
  undescribedEngine,
  type AgentEngine,
  type AgentEngineInfo,
  type DescribedEngineInfo,
  type AgentPreferencesPayload,
  type CodexAccountInfo,
  type CodexModelInfo,
  type CodexModelsPayload,
  type EngineAuthState,
  type EngineModelsPayload,
  type TabInfo,
} from '@kamin/bridge-contracts/types'

/** Main agent for new chats; the server stores it per token (agent:preferences). */
export const defaultEngine = signal<AgentEngine>(LEGACY_ENGINE)

/** The registered engines, in the server's order. */
export const engines = signal<readonly AgentEngineInfo[]>(KNOWN_ENGINES)

/** The description of `engine`: the server's, over what an older server left
 *  out of a known engine's. Data that names no engine is the legacy engine's;
 *  an engine nobody described yet has its id and no traits — never another's. */
export function engineInfo(engine: unknown, list: readonly AgentEngineInfo[] = engines.value): DescribedEngineInfo {
  const id = isAgentEngine(engine) ? engine : LEGACY_ENGINE
  const current = list.find((info) => info.id === id)
  const known = KNOWN_ENGINES.find((info) => info.id === id)
  if (!current) return known ?? undescribedEngine(id)
  if (!known) return { ...current, slashCommands: current.slashCommands ?? [] }
  return { ...known, ...current, slashCommands: current.slashCommands ?? known.slashCommands }
}

/** Last engine:models reply per engine; absent until the selector first asks. */
export const engineCatalogs = signal<Partial<Record<AgentEngine, EngineModelsPayload>>>({})

/** The entries that name `engine`'s models: its current list first, then the
 *  last one it reported. For naming only; the selector offers the current list. */
export function namingModels(engine: AgentEngine): readonly CodexModelInfo[] {
  return labels.value.get(engine) ?? (engine === LEGACY_ENGINE ? CLAUDE_MODELS : [])
}

const labels = computed(() => {
  const lists = engineCatalogs.value
  const saved = lastModelNames.value
  const result = new Map<AgentEngine, readonly CodexModelInfo[]>()
  for (const engine of new Set([...Object.keys(lists), ...Object.keys(saved)] as AgentEngine[])) {
    const names = withPastNames(lists[engine]?.models ?? [], saved[engine])
    result.set(engine, (engine === LEGACY_ENGINE ? [...names, ...CLAUDE_MODELS] : names) as readonly CodexModelInfo[])
  }
  return result
})

/** Engines whose list was asked for and has not come back yet. */
export const catalogsLoading = signal<ReadonlySet<AgentEngine>>(new Set())

/** How long a list request may stay unanswered before the selector says so. */
export const CATALOG_REPLY_MS = 15_000
const catalogTimers = new Map<AgentEngine, { timer: ReturnType<typeof setTimeout>; tabId?: string; nonce: number }>()

/** A request can serve another tab while its sending socket is alive. */
export function orphanedCatalogs(tabs: readonly TabInfo[]): AgentEngine[] {
  const lost: AgentEngine[] = []
  for (const engine of catalogsLoading.value) {
    const pending = catalogTimers.get(engine)
    if (!pending) continue
    if (pending.nonce !== reconnectNonce.value ||
        (pending.tabId && !tabs.some(t => t.id === pending.tabId && t.status === 'connected'))) lost.push(engine)
  }
  return lost
}

export function releaseCatalogs(lost: readonly AgentEngine[]): void {
  if (!lost.length) return
  const loading = new Set(catalogsLoading.peek())
  for (const id of lost) {
    clearTimeout(catalogTimers.get(id)?.timer)
    catalogTimers.delete(id)
    loading.delete(id)
  }
  catalogsLoading.value = loading
}

/** A list request left: loading until its reply, or until `timeoutMs` passes
 *  without one (a dropped socket, a server that ignores it). Then loading ends;
 *  an engine with no list yet shows why, one with a list keeps it. Opening the
 *  menu asks again, and a late reply still lands. */
export function requestingCatalog(engine: AgentEngine, timeoutMs = CATALOG_REPLY_MS, tabId?: string): void {
  clearTimeout(catalogTimers.get(engine)?.timer)
  const timer = setTimeout(() => {
    catalogTimers.delete(engine)
    if (!catalogsLoading.value.has(engine)) return
    const loading = new Set(catalogsLoading.value)
    loading.delete(engine)
    catalogsLoading.value = loading
    const catalog = engineCatalogs.value[engine]
    if (catalog?.models.length) return
    engineCatalogs.value = {
      ...engineCatalogs.value,
      [engine]: {
        ...(catalog ?? { engine, models: [] }),
        noReply: true,
        error: `${engineInfo(engine).name} did not send its models. Open this menu again to retry.`,
      },
    }
  }, timeoutMs)
  catalogTimers.set(engine, { timer, tabId, nonce: reconnectNonce.peek() })
  catalogsLoading.value = new Set([...catalogsLoading.peek(), engine])
}

export function receiveEngineModels(payload: EngineModelsPayload): void {
  const engine = payload.engine
  if (!isAgentEngine(engine)) return
  const models = Array.isArray(payload.models) ? payload.models : []
  batch(() => {
    if (catalogTimers.has(engine)) releaseCatalogs([engine])
    rememberModelNames(engine, models)
    // A list that could not be read again is still the last one known.
    const known = payload.error && !models.length ? engineCatalogs.peek()[engine] : undefined
    const next = { ...known, ...payload, models: known?.models ?? models }
    if (!payload.noReply) delete next.noReply
    engineCatalogs.value = { ...engineCatalogs.peek(), [engine]: next }
  })
}

/** A chat on `engine` was refused for a missing sign-in: show it in the selector. */
export function receiveEngineAccount(engine: unknown, account: CodexAccountInfo): void {
  if (!isAgentEngine(engine) || typeof account?.loggedIn !== 'boolean') return
  const catalog = engineCatalogs.value[engine] ?? { engine, models: [] }
  const reason = account.loggedIn ? null : accountReason(engine, account)
  batch(() => {
    const auth = engineAuth.value
    if (auth) engineAuth.value = { ...auth, [engine]: { loggedIn: account.loggedIn, reason } }
    engineCatalogs.value = { ...engineCatalogs.value, [engine]: { ...catalog, signedOut: reason } }
    if (account.loggedIn) clearRefusal(engine)
  })
}

function accountReason(engine: AgentEngine, account: CodexAccountInfo): string {
  return (
    (typeof account.error?.message === 'string' && account.error.message.trim()) ||
    `${engineInfo(engine).name} is not signed in. An administrator signs in from the Bridge dashboard.`
  )
}

/** Which engines the server is signed in to; null until the server says. */
export const engineAuth = signal<EngineAuthState | null>(null)

/** Whether the tab's server sends its engine registry and so answers
 *  engine:models: false for a server older than both (it ignores engine:models
 *  and still lists ChatGPT models by codex:models); null until its first
 *  agent:preferences, which every server sends when a chat connects. */
export const serverListsEngines = signal<boolean | null>(null)

/** How the selector asks the tab's server for `engine`'s models: by
 *  engine:models, by the old protocol's own request, or not at all (an old
 *  server has no list for it). Unknown server: engine:models. */
export function catalogRequest(engine: AgentEngine): 'engine:models' | 'codex:models' | null {
  if (serverListsEngines.value !== false) return 'engine:models'
  return LEGACY_MODEL_REQUESTS[engine] ?? null
}

/** The old protocol's codex:models reply, kept as that engine's list. */
export function receiveLegacyModels(data: CodexModelsPayload): void {
  for (const engine of Object.keys(LEGACY_MODEL_REQUESTS) as AgentEngine[]) {
    if (LEGACY_MODEL_REQUESTS[engine] !== 'codex:models') continue
    const account = data.account
    receiveEngineModels({
      engine,
      models: Array.isArray(data.models) ? data.models : [],
      unavailable: data.unavailable ?? null,
      signedOut: account && !account.loggedIn ? accountReason(engine, account) : null,
      ...(data.error ? { error: data.error.message } : {}),
    })
  }
}

function clearRefusal(engine: AgentEngine): void {
  const catalog = engineCatalogs.peek()[engine]
  if (!catalog?.error && !catalog?.signedOut && !catalog?.unavailable) return
  engineCatalogs.value = { ...engineCatalogs.peek(), [engine]: { engine, models: catalog.models } }
}

export function receiveAgentPreferences(data: AgentPreferencesPayload): void {
  batch(() => {
    const support = registrySupport(data)
    if (support !== null) serverListsEngines.value = support
    if (isAgentEngine(data.defaultEngine)) defaultEngine.value = data.defaultEngine
    if (Array.isArray(data.engines)) engines.value = data.engines.filter((info) => isAgentEngine(info?.id))
    if (data.auth && typeof data.auth === 'object') {
      for (const { id } of engines.peek()) {
        if (data.auth[id]?.loggedIn && !engineAuth.peek()?.[id]?.loggedIn) clearRefusal(id)
      }
      engineAuth.value = data.auth
    }
  })
}

/** The engines the selector offers: the registry, less an engine an older
 *  server neither signs in nor lists (it would only be an empty group). */
export const offeredEngines = computed(() => {
  const auth = engineAuth.value
  return engines.value.filter((info) => !auth || auth[info.id] !== undefined || engineCatalogs.value[info.id])
})

/** Why chats on `engine` cannot run on this server, or null when they can
 *  (or the state is not known yet — nothing is disabled on a guess). */
export function engineBlock(
  engine: AgentEngine,
  auth: EngineAuthState | null,
  catalog: EngineModelsPayload | undefined,
): string | null {
  const name = engineInfo(engine).name
  if (catalog?.unavailable) return `${name} is unavailable: ${catalog.unavailable}`
  // The live push (preferences or account) is newer than the last list reply.
  const state = auth?.[engine]
  if (state?.loggedIn === false) return state.reason ?? catalog?.signedOut ??
    (!catalog?.noReply && catalog?.error || `${name} is not signed in on this Bridge server.`)
  if (state?.loggedIn === true) return null
  return catalog?.signedOut ?? null
}

/** No engine can run chats: one line pointing at the dashboard. */
export function noEngineNotice(names: readonly string[]): string {
  const list =
    names.length < 2
      ? (names[0] ?? 'No agent')
      : names.length === 2
        ? `Neither ${names[0]} nor ${names[1]}`
        : `None of ${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
  const verb = names.length < 2 ? 'is not' : 'is'
  return `${list} ${verb} signed in on this Bridge server. Sign in from the Bridge dashboard.`
}

export { dashboardUrl, openBridgeDashboard } from '../lib/bridge-dashboard'
