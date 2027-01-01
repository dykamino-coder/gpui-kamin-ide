import { sessionOnce } from './session-once'
// Elicitation and ElicitationResult for an engine whose MCP questions Bridge
// carries itself (hook-capabilities.ts: mode 'bridge'), with Claude Code's
// contract. The matcher is the MCP server's name. An Elicitation hook that
// exits 0 with `hookSpecificOutput.action` answers the request (no card, and
// no ElicitationResult for that answer); exit 2 or a top-level
// `decision: "block"` declines it. An ElicitationResult hook sees the person's
// answer and may replace its action and content, or decline it the same way.
// Any other exit leaves the request as it is and is reported once.
// Hooks run in declaration order and the first decision stands. A request the
// engine withdrew stops waiting at once and starts no further hook; the one in
// flight is never started a second time.
// A request the Bridge client relays (an MCP server the client runs) reaches
// no engine's CLI, so for it Bridge also runs the declarations the CLI would
// run natively, as far as it can execute them (command and http handlers).
import type { PtySession } from '../types/pty'
import type { McpElicitation, McpElicitationAnswer } from '../types/elicitation'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { basePayload, bridgeHooks, hookJsonOutput, noticeHookFailure, runBridgeHook } from './bridge-hook-run'
import { listSession, registeredBy } from './registry'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, RegisteredHook } from './types'

/** Where the question came from: an engine's own MCP client, or the Bridge client. */
export type ElicitationSource = 'engine' | 'client'

/** The declarations a question of this source runs. */
function selectHooks(session: PtySession, event: ElicitationEvent, serverName: string, source: ElicitationSource) {
  if (source === 'engine') return bridgeHooks(session, event, serverName)
  return listSession(session.id).filter(
    (hook) =>
      hook.event === event &&
      (hook.bridgeHook || hook.handler.type === 'command' || hook.handler.type === 'http') &&
      registeredBy(session, hook) &&
      matcherAccepts(hook.matcher, serverName),
  )
}

type ElicitationEvent = 'Elicitation' | 'ElicitationResult'

/** The request ended before its hooks did. */
export const WITHDRAWN = Symbol('elicitation withdrawn')

const ACTIONS: ReadonlySet<unknown> = new Set(['accept', 'decline', 'cancel'])
// A `once` handler is reserved before the first await and released if it failed.
const consumed = new WeakSet<RegisteredHook>()

/** What one hook's result decides; undefined leaves the request as it is. */
function decision(
  event: ElicitationEvent,
  result: HookExecutionResult,
  content: Record<string, unknown> | undefined,
): McpElicitationAnswer | undefined {
  if (result.exitCode === 2) return { action: 'decline' }
  if (result.outcome !== 'success' || result.exitCode !== 0) return undefined
  const data = hookJsonOutput(result)
  if (!data) return undefined
  if (data.decision === 'block') return { action: 'decline' }
  const output = data.hookSpecificOutput
  if (!isRecord(output) || output.hookEventName !== event || !ACTIONS.has(output.action)) return undefined
  const action = output.action as McpElicitationAnswer['action']
  if (action !== 'accept') return { action }
  const values = isRecord(output.content) ? output.content : content
  return values ? { action, content: values } : { action }
}

/** The hook's result, or undefined once the request is withdrawn. */
function untilWithdrawn<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const stop = () => resolve(undefined)
    signal.addEventListener('abort', stop, { once: true })
    void work.then((value) => {
      signal.removeEventListener('abort', stop)
      resolve(value)
    })
  })
}

async function decide(
  session: PtySession,
  event: ElicitationEvent,
  request: McpElicitation,
  input: Record<string, unknown>,
  signal: AbortSignal,
  source: ElicitationSource,
  content?: Record<string, unknown>,
): Promise<McpElicitationAnswer | typeof WITHDRAWN | undefined> {
  const hooks = selectHooks(session, event, request.serverName, source)
  if (!hooks.length) return undefined
  const payload = {
    ...basePayload(session, event),
    mcp_server_name: request.serverName,
    mode: request.mode,
    ...(request.elicitationId ? { elicitation_id: request.elicitationId } : {}),
    ...input,
  }
  for (const hook of hooks) {
    if (signal.aborted) return WITHDRAWN
    if (sessionOnce(hook)) {
      if (consumed.has(hook)) continue
      consumed.add(hook)
    }
    const result = await untilWithdrawn(runBridgeHook(session, hook, payload), signal)
    if (!result) return WITHDRAWN
    const answer = decision(event, result, content)
    if (answer) return answer
    if (result.outcome !== 'success' || result.exitCode !== 0) consumed.delete(hook)
    noticeHookFailure(session, hook, result)
  }
  return undefined
}

/** Before the card: a hook's answer, or undefined to ask the person. */
export function elicitationHook(
  session: PtySession,
  request: McpElicitation,
  signal: AbortSignal,
  source: ElicitationSource = 'engine',
) {
  return decide(
    session,
    'Elicitation',
    request,
    {
      message: request.message,
      ...(request.url ? { url: request.url } : {}),
      ...(request.requestedSchema ? { requested_schema: request.requestedSchema } : {}),
    },
    signal,
    source,
  )
}

/** After the person answered: their answer, or what a hook made of it. */
export async function elicitationResultHook(
  session: PtySession,
  request: McpElicitation,
  answer: McpElicitationAnswer,
  signal: AbortSignal,
  source: ElicitationSource = 'engine',
): Promise<McpElicitationAnswer | typeof WITHDRAWN> {
  const input = { action: answer.action, ...(answer.content ? { content: answer.content } : {}) }
  return (await decide(session, 'ElicitationResult', request, input, signal, source, answer.content)) ?? answer
}
