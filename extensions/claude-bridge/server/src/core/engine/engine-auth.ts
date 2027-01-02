// Which agent engines this Bridge server is signed in to.
//
// The model selector disables engines this server cannot run. A requested
// engine stays with its chat even before it has a transcript. Clients
// get the state with `agent:preferences` and a fresh copy after every sign-in
// or sign-out (`claude:account-updated` / `codex:account-updated`).
//
// `loggedIn: null` means "not known yet": nothing is disabled on a guess.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { CodexRuntime } from '../codex/codex-runtime'
import { claudeAuth, type ClaudeAuthMonitor } from './claude-auth-monitor'
import { AGENT_ENGINES, engineDisplayName } from './engines'
import { engineEnabled } from './engine-enablement'

export interface EngineAuth {
  engineRefusal?: import('@kamin/bridge-contracts/types').EngineRefusalKind
  loggedIn: boolean | null
  /** Why the engine cannot run chats; null when it can (or is unknown). */
  reason: string | null
}
export type EngineAuthState = Record<'claude' | 'codex', EngineAuth> & Partial<Record<AgentEngineId, EngineAuth>>
export { runClaudeAuthStatus, type ClaudeAuthResult } from './claude-auth-status'
export { ClaudeAuthMonitor, claudeAuth, claudeRequestFailed, setClaudeAuthForTests } from './claude-auth-monitor'

export const CLAUDE_SIGNED_OUT = 'Claude is not signed in on this Bridge server.'
export const CODEX_SIGNED_OUT = 'ChatGPT is not signed in on this Bridge server.'

export function claudeEngineAuth(loggedIn: boolean | null): EngineAuth {
  return { loggedIn, reason: loggedIn === false ? CLAUDE_SIGNED_OUT : null }
}

/** ChatGPT state. `probe: false` reads only what is already known and never
 *  starts an app-server; `true` asks it (starting one if needed). */
export async function codexEngineAuth(runtime: CodexRuntime, probe: boolean): Promise<EngineAuth> {
  const availability = await runtime.availability()
  if (!availability.available) {
    return {
      loggedIn: false,
      engineRefusal: 'unavailable',
      reason: `ChatGPT is unavailable: ${availability.reason ?? 'codex does not start'}`,
    }
  }
  const account = probe ? await runtime.account.status() : runtime.account.known()
  if (!account) return { loggedIn: null, reason: null }
  if (account.loggedIn) return { loggedIn: true, reason: null }
  // A blocked proxy or an untrusted CA is not a sign-out: a new GPT chat stays
  // on ChatGPT and shows that reason instead of moving to Claude.
  if (account.checkFailed) return { loggedIn: null, reason: account.error?.message ?? null }
  return { loggedIn: false, reason: account.error?.message ?? CODEX_SIGNED_OUT }
}

export interface EngineAuthDeps {
  claude?: ClaudeAuthMonitor
  runtime: CodexRuntime
}

function disabledEngine(engine: AgentEngineId): EngineAuth | null {
  return engineEnabled(engine)
    ? null
    : {
        loggedIn: false,
        engineRefusal: 'disabled',
        reason: `${engineDisplayName(engine)} is disabled by the administrator.`,
      }
}

/** Both engines; `probe` asks codex (see codexEngineAuth), Claude is waited for briefly. */
export async function engineAuthState(deps: EngineAuthDeps, probe = false, waitMs = 2000): Promise<EngineAuthState> {
  const claude = deps.claude ?? claudeAuth()
  const [claudeLoggedIn, codex, antigravity] = await Promise.all([
    claude.loggedInWithin(waitMs),
    codexEngineAuth(deps.runtime, probe).catch(() => ({ loggedIn: null, reason: null }) as EngineAuth),
    ENGINE_STATE.antigravity(deps, waitMs),
  ])
  const states: Record<AgentEngineId, EngineAuth> = {
    claude: claudeEngineAuth(claudeLoggedIn),
    codex,
    antigravity,
  }
  return Object.fromEntries(
    AGENT_ENGINES.map((engine) => [
      engine,
      disabledEngine(engine) ??
        (states[engine].loggedIn === false ? { engineRefusal: 'sign-in', ...states[engine] } : states[engine]),
    ]),
  ) as EngineAuthState
}

/** Each engine's sign-in probe, waiting at most `waitMs` where it can. */
const ENGINE_STATE: Record<AgentEngineId, (deps: EngineAuthDeps, waitMs: number) => Promise<EngineAuth>> = {
  claude: async (deps, waitMs) => claudeEngineAuth(await (deps.claude ?? claudeAuth()).loggedInWithin(waitMs)),
  codex: (deps) => codexEngineAuth(deps.runtime, true).catch(() => ({ loggedIn: null, reason: null })),
  // Last observed sign-in of the shared account (the probe never starts agy).
  antigravity: async () => {
    // Only what a session saw refuses a chat: the dashboard's token-file check
    // is a guess about agy's storage and must not lock out a signed-in account.
    const { ANTIGRAVITY_SIGN_IN_REQUIRED, antigravityObservedSignIn } = await import('../pty/antigravity-home')
    const loggedIn = antigravityObservedSignIn()
    return { loggedIn, reason: loggedIn === false ? ANTIGRAVITY_SIGN_IN_REQUIRED : null }
  },
}

function engineState(engine: AgentEngineId, deps: EngineAuthDeps, waitMs: number): Promise<EngineAuth> {
  const disabled = disabledEngine(engine)
  return disabled ? Promise.resolve(disabled) : ENGINE_STATE[engine](deps, waitMs)
}

/** Even a reopened chat uses create until its first turn produces a transcript.
 *  An engine named by the client must not be substituted. */
export async function newChatRefusal(engine: AgentEngineId, deps: EngineAuthDeps) {
  const state = await engineState(engine, deps, 3000)
  if (state.loggedIn !== false) return null
  return {
    kind: state.engineRefusal ?? ('sign-in' as const),
    reason: state.reason ?? `${engineDisplayName(engine)} is not signed in.`,
  }
}

/** Why `engine` cannot be the main agent, or null when it can. */
export async function mainAgentRefusal(engine: AgentEngineId, deps: EngineAuthDeps): Promise<string | null> {
  const state = await engineState(engine, deps, 3000)
  return state.loggedIn === false ? state.reason : null
}
