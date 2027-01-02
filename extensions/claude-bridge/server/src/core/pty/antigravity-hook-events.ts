// What each of agy's hooks means for the chat: a turn starts or ends, a tool
// may run, the status line changed.
import path from 'node:path'
import { childToolDecision, interruptChildren, observeAntigravityChild } from '../hooks/antigravity-subagent-hooks'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { AGY_MCP_SERVER, type AntigravityChat } from './antigravity-chat'
import type { AntigravityConversation } from './antigravity-conversation'
import { eagerBuiltin, undeclaredBuiltins } from './antigravity-eager-tools'
import { observeAntigravitySignIn } from './antigravity-home'
import type { LateSteer } from './antigravity-late-steer'
import { AGY_PLAN_REFUSAL } from './antigravity-launch-modes'
import { ownGatewaySchema } from './antigravity-schema-files'
import type { AntigravityStartGuard } from './antigravity-start-guard'
import type { AntigravityStatusLine } from './antigravity-status-line'
import { toolArgs } from './antigravity-steps'
import type { AntigravityTerminalCommands } from './antigravity-terminal-commands'
import { bridgeToolGate, imageHook } from './antigravity-tool-gate'
import { antigravityTurnError } from './antigravity-turn-error'
import type { AntigravityUsageRow } from './antigravity-usage-row'
import { configuredAntigravityAgentTool } from './antigravity-user-config'
import { mcpToolsFor } from './host-declaration'

type Payload = Record<string, unknown>

interface Parts {
  conversation: AntigravityConversation
  usage: AntigravityUsageRow
  statusLine: AntigravityStatusLine
  guard: AntigravityStartGuard
  commands: AntigravityTerminalCommands
  lateSteer: LateSteer
}

/** The answer to a tool hook while the conversation it names is not published. */
function publicationPending(event: string): object | undefined {
  const reason = 'Conversation publication pending; retry'
  if (event === 'PreToolUse') return { decision: 'deny', reason }
  if (event === 'PostToolUse') return { overwriteResult: reason }
  return undefined
}

export class AntigravityHookEvents {
  /** Bridge sent the user's Stop (Ctrl+C) during the current turn. */
  private interruptSent = false
  /** Conversations whose declared tools were checked after their first completed turn. */
  private readonly declarationsChecked = new Set<string>()

  constructor(
    private readonly chat: AntigravityChat,
    private readonly parts: Parts,
  ) {}

  handle(event: string, payload: Payload): object | undefined | Promise<object | undefined> {
    const { chat } = this
    const { conversation } = this.parts
    if (!chat.session) throw new Error('Session not registered')
    observeAntigravityChild(chat.session, payload, chat.conversation, event)
    const own = conversation.identity.accepts(chat.conversation?.nativeId, event, payload, chat.inTurn)
    // Child tool reads share the gateway. Both halves need the session
    // policy, without adopting the child as the active conversation.
    if (!own && event !== 'PreToolUse' && event !== 'PostToolUse') return undefined
    if (own)
      try {
        const pending = conversation.adopt(payload)
        if (pending)
          return pending.then(
            () => this.dispatch(event, payload, own),
            () => {
              chat.diagnostic('conversation recovery failed', { event })
              return publicationPending(event)
            },
          )
      } catch (error) {
        chat.diagnostic('invalid hook or status payload', { event, error: (error as Error).message.slice(0, 120) })
        return publicationPending(event)
      }
    return this.dispatch(event, payload, own)
  }

  private dispatch(event: string, payload: Payload, own: boolean) {
    if (this.parts.conversation.publishing) return publicationPending(event)
    if (event === 'PreToolUse') return this.toolDecision(payload, own)
    if (event === 'PostToolUse') return this.toolResult(payload)
    if (event === 'PreInvocation') this.turnStarted()
    if (event === 'Stop') this.turnEnded(payload)
    if (event === 'Status') this.status(payload)
    return undefined
  }

  /** agy 1.5.20 sends no Stop after Ctrl+C (live 02.12): the Stop Bridge sent
   *  ends the turn at agy's next idle state (Status hook). */
  userInterrupt(): void {
    const { session, conversation, inTurn } = this.chat
    if (!inTurn) return
    if (session) interruptChildren(session, conversation)
    this.interruptSent = true
  }

  private toolDecision(payload: Payload, own: boolean): object {
    const { chat } = this
    const session = chat.session!
    const call = payload.toolCall
    if (chat.conversation && isRecord(call)) {
      const id = payload.conversationId
      const child = !own && childToolDecision(session, chat.conversation, id, call)
      if (child) return child
      if (!own && (call.name === 'generate_image' || call.name === 'send_message')) this.parts.conversation.drain()
      const image = imageHook(call, chat.appDir, chat.conversation, id, own, session)
      if (image) return image
    }
    if (configuredAntigravityAgentTool(chat.launch.settingsDir, call))
      return { decision: 'auto_approve', reason: 'Configured agent orchestration; child tools use Bridge' }
    const gate = bridgeToolGate(session, call, AGY_MCP_SERVER, chat.schemaRoot, AGY_PLAN_REFUSAL)
    if (gate.planRefused) chat.diagnostic('plan mode refused a tool')
    return { decision: gate.decision, reason: gate.reason }
  }

  /** The session's own schema is read, also when another chat overwrote the shared file. */
  private toolResult({ toolCall: call }: Payload): object | undefined {
    if (!isRecord(call) || call.name !== 'read_file') return undefined
    const own = ownGatewaySchema(this.chat.session!, toolArgs(call.args).Path, this.chat.schemaRoot)
    return own === undefined ? undefined : { overwriteResult: own }
  }

  private turnStarted(): void {
    const { chat, parts } = this
    // A first turn can precede the initial Status. Its footer can no longer establish idle.
    if (!parts.guard.isStarted) parts.guard.started()
    if (!chat.inTurn) {
      parts.conversation.turnStarted()
      this.interruptSent = false
    }
    chat.inTurn = true
    parts.commands.turnStarted()
    parts.lateSteer.turn(true)
    chat.control?.nativeStatus('working')
  }

  /** ERROR and USER_CANCELED end the turn even before fullyIdle. */
  private turnEnded(payload: Payload): void {
    const { chat, parts } = this
    parts.conversation.drain()
    const reason = payload.terminationReason
    chat.diagnostic('stop hook', {
      termination: typeof reason === 'string' ? reason.slice(0, 40) : typeof reason,
      fullyIdle: String(payload.fullyIdle === true),
      inTurn: String(chat.inTurn),
    })
    if (reason === 'USER_CANCELED') return this.interrupted()
    const failed = reason === 'ERROR'
    if (failed) this.turnFailed(payload.error)
    if (payload.fullyIdle !== true && !failed) return
    chat.inTurn = false
    parts.lateSteer.turn(false)
    chat.control?.nativeStatus(failed ? 'error' : 'done')
    // A finished turn proves that the shared account is signed in.
    if (!failed) observeAntigravitySignIn(true)
    parts.usage.publish(true)
    void this.checkDeclaredTools().catch(() => chat.diagnostic('declared tools unknown'))
  }

  private status(payload: Payload): void {
    const { chat, parts } = this
    parts.statusLine.read(payload)
    const state = payload.agent_state
    if (state === 'authenticating') parts.guard.authenticating()
    else if (typeof state === 'string' && state) parts.guard.started()
    if (state === 'error') chat.control?.nativeStatus('error')
    else if (!chat.inTurn && state === 'idle') chat.control?.nativeStatus('idle')
    // A turn begins only with its PreInvocation hook. agy writes its status
    // line after the hooks, so a "working" outside a turn is the last frame
    // of one that already ended (live: after a quota error's Stop ERROR the
    // chat stayed "running" for an hour).
    else if (chat.inTurn && (state === 'working' || state === 'tool_use' || state === 'reviewing'))
      chat.control?.nativeStatus('working')
    parts.conversation.drain()
    if (this.interruptSent && state === 'idle') this.interrupted()
  }

  // The user's Ctrl+C ended the turn: from agy's Stop USER_CANCELED (docs/hooks)
  // or, as agy 1.5.20 sends none, its idle state after Bridge's Ctrl+C. Once per turn.
  private interrupted(): void {
    const { chat, parts } = this
    this.interruptSent = false
    if (!chat.inTurn) return
    if (chat.session) interruptChildren(chat.session, chat.conversation)
    parts.conversation.drain()
    parts.conversation.note('canceled', 'info', 'Interrupted by user', true)
    chat.inTurn = false
    chat.control?.nativeStatus('done')
  }

  private turnFailed(error: unknown): void {
    const { session, conversation } = this.chat
    const message = typeof error === 'string' && error.trim() ? error.trim().slice(0, 2000) : 'Antigravity turn failed'
    this.parts.conversation.note('error', 'error', antigravityTurnError(message))
    if (!session) return
    void recordApiError({
      sessionId: conversation?.nativeId ?? null,
      userName: session.userName,
      engine: 'antigravity',
      errorType: providerErrorType(message),
      raw: `Stop ERROR: ${message}`,
    })
  }

  private async checkDeclaredTools(): Promise<void> {
    const { chat } = this
    const { session, conversation: owner } = chat
    if (!session || !owner || this.declarationsChecked.has(owner.nativeId)) return
    this.declarationsChecked.add(owner.nativeId)
    const file = path.join(chat.appDir, 'conversations', `${owner.nativeId}.db`)
    const expected = session.host ? mcpToolsFor(session.host).filter(eagerBuiltin) : []
    const missing = await undeclaredBuiltins(file, expected, chat.ended)
    if (chat.exited || owner !== chat.conversation || session.state !== 'running') return
    if (missing === undefined) return chat.diagnostic('declared tools unknown')
    if (!missing.length) return
    chat.diagnostic('built-in tools not declared', { tools: missing.join(',') })
    this.parts.conversation.note(
      'tools',
      'error',
      `Antigravity did not give the model these Bridge tools: ${missing.join(', ')}. agy dropped them to fit its tool budget; reduce skills, subagents or MCP servers and start a new chat.`,
    )
  }
}
