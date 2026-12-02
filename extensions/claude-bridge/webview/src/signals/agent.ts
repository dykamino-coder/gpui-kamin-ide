// Agent engine state for the chat's menus: the registered engines as the
// server describes them, each engine's model list and sign-in state, and the
// user's main agent. Nothing here names an engine: the server's registry
// (agent:preferences `engines`) is the one list, KNOWN_ENGINES only stands in
// for a server that does not send it yet.
import { computed, signal } from '@preact/signals'
import {
  isAgentEngine,
  KNOWN_ENGINES,
  LEGACY_ENGINE,
  type AgentEngine,
  type AgentEngineInfo,
  type AgentPreferencesPayload,
  type CodexAccountInfo,
  type EngineAuthState,
  type EngineModelsPayload,
} from '../../shared/types'

/** Main agent for new chats; the server stores it per token (agent:preferences). */
export const defaultEngine = signal<AgentEngine>(LEGACY_ENGINE)

/** The registered engines, in the server's order. */
export const engines = signal<readonly AgentEngineInfo[]>(KNOWN_ENGINES)

/** The description of `engine`; an unknown or missing one is the legacy engine's. */
export function engineInfo(engine: unknown, list: readonly AgentEngineInfo[] = engines.value): AgentEngineInfo {
  const id = isAgentEngine(engine) ? engine : LEGACY_ENGINE
  return list.find(info => info.id === id) ?? KNOWN_ENGINES.find(info => info.id === id) ?? KNOWN_ENGINES[0]!
}

/** Last engine:models reply per engine; absent until the selector first asks. */
export const engineCatalogs = signal<Partial<Record<AgentEngine, EngineModelsPayload>>>({})

/** Engines whose list was asked for and has not come back yet. */
export const catalogsLoading = signal<ReadonlySet<AgentEngine>>(new Set())

export function requestingCatalog(engine: AgentEngine): void {
  catalogsLoading.value = new Set([...catalogsLoading.value, engine])
}

export function receiveEngineModels(payload: EngineModelsPayload): void {
  const engine = payload.engine
  if (!isAgentEngine(engine)) return
  const models = Array.isArray(payload.models) ? payload.models : []
  engineCatalogs.value = { ...engineCatalogs.value, [engine]: { ...payload, models } }
  const loading = new Set(catalogsLoading.value)
  loading.delete(engine)
  catalogsLoading.value = loading
}

/** A chat on `engine` was refused for a missing sign-in: show it in the selector. */
export function receiveEngineAccount(engine: unknown, account: CodexAccountInfo): void {
  if (!isAgentEngine(engine)) return
  const catalog = engineCatalogs.value[engine] ?? { engine, models: [] }
  engineCatalogs.value = {
    ...engineCatalogs.value,
    [engine]: { ...catalog, signedOut: account.loggedIn ? null : accountReason(engine, account) },
  }
}

function accountReason(engine: AgentEngine, account: CodexAccountInfo): string {
  return account.error?.message ?? `${engineInfo(engine).name} is not signed in. An administrator signs in from the Bridge dashboard.`
}

/** Which engines the server is signed in to; null until the server says. */
export const engineAuth = signal<EngineAuthState | null>(null)

export function receiveAgentPreferences(data: AgentPreferencesPayload): void {
  if (isAgentEngine(data.defaultEngine)) defaultEngine.value = data.defaultEngine
  if (Array.isArray(data.engines)) {
    const known = data.engines.filter(info => isAgentEngine(info?.id))
    if (known.length) engines.value = known
  }
  if (data.auth && typeof data.auth === 'object') engineAuth.value = data.auth
}

/** The engines the selector offers: the registry, less an engine an older
 *  server neither signs in nor lists (it would only be an empty group). */
export const offeredEngines = computed(() => {
  const auth = engineAuth.value
  return engines.value.filter(info => !auth || auth[info.id] !== undefined || engineCatalogs.value[info.id])
})

/** Why chats on `engine` cannot run on this server, or null when they can
 *  (or the state is not known yet — nothing is disabled on a guess). */
export function engineBlock(engine: AgentEngine, auth: EngineAuthState | null, catalog: EngineModelsPayload | undefined): string | null {
  const name = engineInfo(engine).name
  if (catalog?.unavailable) return `${name} is unavailable: ${catalog.unavailable}`
  // The live push (agent:preferences) is newer than the last list reply.
  const state = auth?.[engine]
  if (state?.loggedIn === false) return state.reason ?? `${name} is not signed in on this Bridge server.`
  if (state?.loggedIn === true) return null
  return catalog?.signedOut ?? null
}

/** No engine can run chats: one line pointing at the dashboard. */
export function noEngineNotice(names: readonly string[]): string {
  const list = names.length < 2 ? (names[0] ?? 'No agent')
    : names.length === 2 ? `Neither ${names[0]} nor ${names[1]}`
      : `None of ${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
  const verb = names.length < 2 ? 'is not' : 'is'
  return `${list} ${verb} signed in on this Bridge server. Sign in from the Bridge dashboard.`
}

/** The Bridge dashboard of the server behind `serverUrl` (ws(s)://host/ws/session). */
export function dashboardUrl(serverUrl: string): string {
  const base = serverUrl.trim().replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/ws\/session\/?$/, '').replace(/\/+$/, '')
  return `${base}/ui`
}
