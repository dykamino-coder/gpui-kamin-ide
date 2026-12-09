// Agent engine state for the chat's menus: the registered engines as the
// server describes them, each engine's model list and sign-in state, and the
// user's main agent. Nothing here names an engine: the server's registry
// (agent:preferences `engines`) is the one list, KNOWN_ENGINES only stands in
// for a server that does not send it yet.
import { computed, signal } from '@preact/signals'
import { modelsOf } from '../lib/model-options'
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
} from '../../shared/types'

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

// The names of models are their engine's: its list (engine:models). The last
// list each engine reported is kept — through a read that fails, and across a
// restart in the host's settings (layout `engineModelNames`) — so a chat that
// is not connected yet, a reopened one, and the switch dividers of its history
// name models as the engine does, never by an internal id. Only what names a
// model is kept, not what the selector offers.
export type NamedModel = Pick<CodexModelInfo, 'id' | 'model' | 'displayName' | 'efforts'>
export type ModelNames = Partial<Record<AgentEngine, readonly NamedModel[]>>

function namedModels(list: unknown): NamedModel[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((m) => {
    if (!m || typeof m !== 'object') return []
    const { id, model, displayName, efforts } = m as Record<string, unknown>
    if (typeof id !== 'string' || typeof model !== 'string' || !model || typeof displayName !== 'string' || !displayName)
      return []
    const variants = efforts && typeof efforts === 'object' && !Array.isArray(efforts)
      ? Object.fromEntries(Object.entries(efforts).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : undefined
    return [{ id, model, displayName, ...(variants ? { efforts: variants } : {}) }]
  })
}

/** The last list each engine reported, as far as it names models. */
export const lastModelNames = signal<ModelNames>({})

let saveModelNames: ((names: ModelNames) => void) | null = null

/** At start-up: the names the host kept, and where to keep new ones. A list
 *  that arrived before them is newer and stays. */
export function keepModelNames(saved: unknown, save: (names: ModelNames) => void): void {
  saveModelNames = save
  const restored: ModelNames = {}
  if (saved && typeof saved === 'object') {
    for (const [engine, list] of Object.entries(saved)) {
      const named = isAgentEngine(engine) ? namedModels(list) : []
      if (named.length) restored[engine as AgentEngine] = named
    }
  }
  lastModelNames.value = { ...restored, ...lastModelNames.value }
}

function rememberModelNames(engine: AgentEngine, models: readonly CodexModelInfo[]): void {
  const named = namedModels(models)
  if (!named.length) return
  lastModelNames.value = { ...lastModelNames.value, [engine]: named }
  try { saveModelNames?.(lastModelNames.value) } catch { /* the in-memory names still serve */ }
}
/** The entries that name `engine`'s models: its current list first, then the
 *  last one it reported. For naming only; the selector offers the current list. */
export function namingModels(engine: AgentEngine): readonly CodexModelInfo[] {
  const current = modelsOf(engine, engineCatalogs.value[engine]?.models)
  const last = (lastModelNames.value[engine] ?? []) as readonly CodexModelInfo[]
  return last.length ? [...current, ...last] : current
}

/** Engines whose list was asked for and has not come back yet. */
export const catalogsLoading = signal<ReadonlySet<AgentEngine>>(new Set())

/** How long a list request may stay unanswered before the selector says so. */
export const CATALOG_REPLY_MS = 15_000
const catalogTimers = new Map<AgentEngine, ReturnType<typeof setTimeout>>()

/** A list request left: loading until its reply, or until `timeoutMs` passes
 *  without one (a dropped socket, a server that ignores it). Then loading ends;
 *  an engine with no list yet shows why, one with a list keeps it. Opening the
 *  menu asks again, and a late reply still lands. */
export function requestingCatalog(engine: AgentEngine, timeoutMs = CATALOG_REPLY_MS): void {
  catalogsLoading.value = new Set([...catalogsLoading.value, engine])
  clearTimeout(catalogTimers.get(engine))
  catalogTimers.set(engine, setTimeout(() => {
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
        error: `${engineInfo(engine).name} did not send its models. Open this menu again to retry.`,
      },
    }
  }, timeoutMs))
}

export function receiveEngineModels(payload: EngineModelsPayload): void {
  const engine = payload.engine
  if (!isAgentEngine(engine)) return
  clearTimeout(catalogTimers.get(engine))
  catalogTimers.delete(engine)
  const models = Array.isArray(payload.models) ? payload.models : []
  rememberModelNames(engine, models)
  engineCatalogs.value = {
    ...engineCatalogs.value,
    [engine]: { ...payload, models },
  }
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
    [engine]: {
      ...catalog,
      signedOut: account.loggedIn ? null : accountReason(engine, account),
    },
  }
}

function accountReason(engine: AgentEngine, account: CodexAccountInfo): string {
  return (
    account.error?.message ??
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

export function receiveAgentPreferences(data: AgentPreferencesPayload): void {
  if (isAgentEngine(data.defaultEngine)) {
    defaultEngine.value = data.defaultEngine
    // A full payload (not an error reply): its `engines` tell the server's age.
    serverListsEngines.value = Array.isArray(data.engines)
  }
  // The server's registry, as it is: an empty one (no engine registered) offers
  // none, instead of keeping the stand-in list of engines the server lacks.
  if (Array.isArray(data.engines)) engines.value = data.engines.filter((info) => isAgentEngine(info?.id))
  if (data.auth && typeof data.auth === 'object') engineAuth.value = data.auth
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
  // The live push (agent:preferences) is newer than the last list reply.
  const state = auth?.[engine]
  if (state?.loggedIn === false) return state.reason ?? `${name} is not signed in on this Bridge server.`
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

/** The Bridge dashboard of the server behind `serverUrl` (ws(s)://host/ws/session). */
export function dashboardUrl(serverUrl: string): string {
  const base = serverUrl
    .trim()
    .replace(/^ws(s?):\/\//i, 'http$1://')
    .replace(/\/ws\/session\/?$/, '')
    .replace(/\/+$/, '')
  return `${base}/ui`
}
