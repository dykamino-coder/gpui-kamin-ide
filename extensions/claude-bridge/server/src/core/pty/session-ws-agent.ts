// Engine-level WS requests that are not bound to one chat: the user's main
// agent and the GPT model list for the selector. Replies are non-fatal — the
// socket and any session on it stay as they are.
//
// `agent:preferences` carries the main agent and which engines this server is
// signed in to (`auth`); it is pushed after session:created, after every GPT
// list request and to every open socket when a sign-in changes.
import type { WebSocket as WS } from 'ws'
import { runtimeCounter } from '../utils/runtime-counters'
import { BoundedMap } from '../utils/bounded-map'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { EngineBrandIcon } from '@kamin/bridge-contracts/engine-icons'
import { chatMenu } from '@kamin/bridge-contracts/chat-menu'
import { resolveToken } from '../auth/tokens'
import { classifyCodexError } from '../codex/codex-errors'
import { codexRuntime, type CodexRuntime } from '../codex/codex-runtime'
import { getDefaultEngine, setDefaultEngine } from '../engine/agent-preferences'
import { engineAuthState, mainAgentRefusal, type ClaudeAuthMonitor, type EngineAuthState } from '../engine/engine-auth'
import type { EngineChatTraits, EngineDescriptor } from '../engine/engine-descriptor'
import { AGENT_ENGINES, engineDescriptor, isAgentEngineId } from '../engine/engines'
import { lastEngineModels, rememberEngineModels } from '../engine/model-names'
import type { EngineModel, EngineModelCatalog } from './engine-driver'
import { sendToClient } from './session-io'

export type AgentWsMessage =
  | { type: 'agent:set-default-engine'; engine: unknown }
  | { type: 'codex:models'; token?: string }
  | { type: 'engine:models'; engine: unknown; token?: string; preferences?: boolean }

/** The model list of an engine whose driver lists its models (EngineDriver.listModels). */
async function sendEngineModels(ws: WS, engine: unknown): Promise<void> {
  if (!isAgentEngineId(engine)) {
    sendToClient(ws, { type: 'engine:models', engine: null, models: [], error: 'Unknown engine' })
    return
  }
  const driver = (await import('./engine-drivers')).engineDriver(engine)
  if (!driver.modelCatalog && !driver.listModels) {
    sendToClient(ws, { type: 'engine:models', engine, models: [], error: 'This engine has no model list' })
    return
  }
  try {
    let sent: EngineModel[] | undefined
    const publish = (catalog: EngineModelCatalog) => {
      if (sent === catalog.models) return
      sent = catalog.models
      rememberEngineModels(engine, catalog.models)
      sendToClient(ws, { type: 'engine:models', engine, ...catalog })
    }
    if (driver.modelCatalog) publish(await driver.modelCatalog())
    else publish({ models: await driver.listModels!((models) => publish({ models })) })
  } catch (error) {
    // A failed read does not take the names away: the last list read goes with
    // the error (model-names.ts), so the chat keeps naming its models.
    const models = lastEngineModels(engine) ?? []
    sendToClient(ws, { type: 'engine:models', engine, models, error: (error as Error).message.slice(0, 200) })
  }
}

export interface AgentWsDeps {
  runtime?: () => CodexRuntime
  claude?: ClaudeAuthMonitor
  resolveToken?: (token: string) => Promise<{ tokenId: string } | null>
  getDefaultEngine?: (tokenId: string) => Promise<AgentEngineId>
  setDefaultEngine?: (tokenId: string, engine: AgentEngineId) => Promise<void>
}

function authDeps(deps: AgentWsDeps) {
  return { runtime: (deps.runtime ?? codexRuntime)(), ...(deps.claude ? { claude: deps.claude } : {}) }
}

export async function handleAgentWsMessage(
  ws: WS,
  msg: AgentWsMessage,
  authenticatedTokenId: string | null,
  deps: AgentWsDeps = {},
): Promise<void> {
  if (msg.type === 'agent:set-default-engine') {
    if (!authenticatedTokenId) {
      sendToClient(ws, { type: 'agent:preferences', error: 'Not authenticated — send session:create first' })
      return
    }
    if (!isAgentEngineId(msg.engine)) {
      sendToClient(ws, { type: 'agent:preferences', error: 'Unknown engine' })
      return
    }
    // The main agent is never an engine this server cannot run.
    const refusal = await mainAgentRefusal(msg.engine, authDeps(deps))
    if (refusal) {
      await sendAgentPreferences(ws, authenticatedTokenId, deps, { error: refusal })
      return
    }
    await (deps.setDefaultEngine ?? setDefaultEngine)(authenticatedTokenId, msg.engine)
    await sendAgentPreferences(ws, authenticatedTokenId, deps)
    return
  }

  let tokenId = authenticatedTokenId
  if (!tokenId && typeof msg.token === 'string') {
    tokenId = (await (deps.resolveToken ?? resolveToken)(msg.token))?.tokenId ?? null
  }
  if (!tokenId) {
    if (msg.type === 'engine:models')
      sendToClient(ws, { type: 'engine:models', engine: null, models: [], error: 'Invalid token' })
    else sendToClient(ws, { type: 'codex:models', models: [], error: { kind: 'other', message: 'Invalid token' } })
    return
  }
  if (msg.type === 'engine:models') {
    await sendEngineModels(ws, msg.engine)
    // The selector asks every engine at once and marks one request: a single
    // fresh sign-in state per opening, not one per engine.
    if (msg.preferences) await sendAgentPreferences(ws, tokenId, deps, {}, true)
    return
  }
  const runtime = (deps.runtime ?? codexRuntime)()
  // No codex on this server: the client shows the ChatGPT group as unavailable.
  const availability = await runtime.availability()
  if (!availability.available) {
    sendToClient(ws, { type: 'codex:models', models: [], unavailable: availability.reason })
  } else {
    try {
      const [models, account] = await Promise.all([runtime.models.list(), runtime.account.status()])
      rememberEngineModels('codex', models)
      sendToClient(ws, { type: 'codex:models', models, account })
    } catch (error) {
      sendToClient(ws, { type: 'codex:models', models: [], error: classifyCodexError((error as Error).message) })
    }
  }
  // The selector just opened: a fresh sign-in state for both engines.
  await sendAgentPreferences(ws, tokenId, deps, {}, true)
}

/** Main agent + sign-in state of both engines. `probe` asks codex (starting
 *  its app-server); without it only an already known ChatGPT state is sent. */
export async function agentPreferencesPayload(
  tokenId: string,
  deps: AgentWsDeps = {},
  probe = false,
): Promise<{ defaultEngine?: AgentEngineId; auth?: EngineAuthState; engines: AgentEngineInfo[]; error?: string }> {
  const [choice, auth] = await Promise.all([
    readMainAgent(tokenId, deps),
    engineAuthState(authDeps(deps), probe).catch(() => undefined),
  ])
  return {
    ...choice,
    ...(auth ? { auth } : {}),
    engines: agentEngineInfos(),
    ...(choice.error || auth ? {} : { error: SIGN_IN_STATE_UNREADABLE }),
  }
}

/** Recent confirmed preferences; old tokens cannot retain entries forever. */
const confirmedMainAgent = new BoundedMap<string, AgentEngineId>(256)
runtimeCounter('confirmedMainAgent', () => confirmedMainAgent.size)
export const MAIN_AGENT_UNREADABLE = 'The main agent setting could not be read; the last known choice is shown.'
export const SIGN_IN_STATE_UNREADABLE = 'The sign-in state of the engines could not be read.'

/** The user's main agent as stored. A read that fails says so (`error`) and
 *  gives the last value a read confirmed, or none: the default (Claude) is the
 *  answer only of a read that succeeded and found nothing stored — a client
 *  told "Claude" would show and start the wrong engine for a ChatGPT or
 *  Antigravity user. */
async function readMainAgent(
  tokenId: string,
  deps: AgentWsDeps,
): Promise<{ defaultEngine?: AgentEngineId; error?: string }> {
  try {
    const defaultEngine = await (deps.getDefaultEngine ?? getDefaultEngine)(tokenId)
    confirmedMainAgent.set(tokenId, defaultEngine)
    return { defaultEngine }
  } catch {
    const last = confirmedMainAgent.get(tokenId)
    return { ...(last ? { defaultEngine: last } : {}), error: MAIN_AGENT_UNREADABLE }
  }
}

/** The registered engines as the chat client builds its menus from them, in
 *  registry order. */
export interface AgentEngineInfo extends EngineChatTraits {
  brandIcon?: EngineBrandIcon
  id: AgentEngineId
  name: string
  /** Price table of the engine's usage lines (shared/engine-pricing.ts): the
   *  chat's cost chip prices each engine by it. */
  pricing: EngineDescriptor['pricing']
  /** The menu's names, for clients before the menu read slashCommands. */
  chatCommands: readonly string[]
}

export function agentEngineInfos(): AgentEngineInfo[] {
  return AGENT_ENGINES.map((id) => {
    const descriptor = engineDescriptor(id)
    return {
      id,
      name: descriptor.displayName,
      pricing: descriptor.pricing,
      ...descriptor.chat,
      chatCommands: chatMenu(descriptor.chat.slashCommands).map((command) => command.name),
      ...(descriptor.icon.paths.length ? { brandIcon: { paths: descriptor.icon.paths, color: descriptor.color } } : {}),
    }
  })
}

/** Tells the client the user's main agent and the engines' sign-in state. */
export async function sendAgentPreferences(
  ws: WS,
  tokenId: string,
  deps: AgentWsDeps = {},
  extra: { error?: string } = {},
  probe = false,
): Promise<void> {
  // Always an answer: an open selector waits for this message.
  const payload = await agentPreferencesPayload(tokenId, deps, probe)
  sendToClient(ws, { type: 'agent:preferences', ...payload, ...(extra.error ? { error: extra.error } : {}) })
}

/** A sign-in changed: every open socket gets the new state. */
export async function broadcastAgentPreferences(
  sockets: ReadonlyMap<string, ReadonlySet<WS>>,
  deps: AgentWsDeps = {},
): Promise<void> {
  // Probe codex only once it has an app-server (knownAccount); a Claude-only
  // server never starts one for this.
  const auth = await engineAuthState(authDeps(deps), false)
  await Promise.all(
    [...sockets].map(async ([tokenId, set]) => {
      const choice = await readMainAgent(tokenId, deps)
      for (const ws of set)
        sendToClient(ws, { type: 'agent:preferences', ...choice, auth, engines: agentEngineInfos() })
    }),
  )
}
