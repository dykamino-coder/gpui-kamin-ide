// The answer Claude is writing, shown before the CLI stores it. The CLI's
// requests go through a proxy of the session (native-mitm.ts), which reads the
// answer as it comes. The chat draws it until the transcript brings the stored
// row with the same message id.
import type { PtySession } from '../types/pty'
import { infoLog, warnLog } from '../logging'
import { startClaudeNetworkProxy } from '../network/claude-proxy'
import { claudeStreamingEnabled } from '../network/environment'
import { claudeUpstreamProxy } from '../network/transport'
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'
import type { NativeMitmOptions } from '../proxy/mitm-options'
import { getStreamingSettings, type StreamingSettings } from '../proxy/streaming-settings'
import { registeredTimers } from '../utils/registered-timers'
import type { devCli } from './dev-cli'
import type { EngineLaunch } from './engine-driver'
import { noteToolContext } from './claude-call-context'
import { streamDelta, streamEntry } from './stream-delivery'
import { bindRequest, questionAtDispatch, userText, type Origin } from './interrupted-preview'
import { sendToClient } from './session-io'
import { startupStep } from './session-startup'
import { sessionCliControl } from './cli-control-registry'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.claude-live-stream')
/** Between two whole copies of one answer for an old client. */
const OLD_CLIENT_PAUSE_MS = 100
const LOG_EVERY = 25

export type LiveStream = Awaited<ReturnType<typeof startClaudeNetworkProxy>>

/** What the person chose not to see while it is written. */
function isHidden(entry: SynthAssistantEntry, settings: StreamingSettings): boolean {
  if (entry.isSidechain && !settings.showSideQuests) return true
  if (settings.showThinkingStream || !entry.__streaming) return false
  const { content } = entry.message
  return content.length > 0 && content.every((block) => block.type === 'thinking' || block.type === 'redacted_thinking')
}

/** The question of a side request. While tools of the turn run, the CLI puts stand-ins
 *  for their results before it, in the same message. */
function sideQuestion(message: unknown): string | undefined {
  const row = message as { content?: unknown } | undefined
  if (!Array.isArray(row?.content)) return userText(message)
  return userText({ ...row, content: row.content.filter((block) => block?.type !== 'tool_result') })
}

/** What a message is made of, never its words. */
function blockTypes(message: unknown): unknown[] | undefined {
  const content = (message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) ? content.map((block) => block?.type) : undefined
}

/** Frames for the clients of both protocols. A current one gets the whole answer
 *  when a block begins or ends, and the text added in between. An old one gets
 *  whole copies, ten a second at most: more of them reached it merged into one. */
export class LiveAnswerFrames {
  /** The newest copy of each answer that waits for its pause to end. */
  private readonly waiting = new Map<string, { timer: NodeJS.Timeout; latest?: SynthAssistantEntry }>()
  private sent = 0

  /** `session`: a frame can only come once its CLI runs. */
  constructor(
    private readonly sessionId: string,
    private readonly session: () => PtySession,
    private readonly settings: StreamingSettings,
  ) {}

  readonly handlers: Pick<
    NativeMitmOptions,
    'onStatus' | 'onSnapshot' | 'onDelta' | 'onEntryUpdate' | 'onMessagesRequest'
  > = {
    onStatus: (info) => this.send({ type: 'streaming:status', sessionId: this.sessionId, ...info }),
    onDelta: (delta) => {
      if (this.isCurrent()) streamDelta(this.session(), delta)
    },
    onMessagesRequest: (side) => {
      if (side) return (last) => this.aside(last)
      const origin = questionAtDispatch(this.session())
      if ('reason' in origin) return this.answer(origin)
      return (last) => this.answer(bindRequest(origin, last))
    },
    ...this.answer({ reason: 'request-not-inspected' }),
  }

  private answer(origin: Origin): Pick<NativeMitmOptions, 'onSnapshot' | 'onEntryUpdate'> {
    return {
      // A delta must not overtake the snapshot that opened its block.
      onSnapshot: (entry) => {
        if (this.isCurrent() && !isHidden(entry, this.settings)) streamEntry(this.session(), entry, false, origin)
      },
      onEntryUpdate: (entry) => {
        if (!this.isCurrent() && !isHidden(entry, this.settings)) this.copy(entry, origin)
      },
    }
  }

  /** What the CLI asks for itself. An answer to the chat's own side question goes to its receipt. */
  private aside(message: unknown): Pick<NativeMitmOptions, 'onSnapshot' | 'onEntryUpdate'> {
    const side = sessionCliControl(this.session())?.dialog.side
    const onEntryUpdate = side?.answer(sideQuestion(message))
    if (side?.own && !onEntryUpdate) infoLog('[side question] another request', { sessionId: this.sessionId, blocks: blockTypes(message) })
    return onEntryUpdate ? { onSnapshot() {}, onEntryUpdate } : this.answer({ reason: 'request-not-inspected' })
  }

  private isCurrent(): boolean {
    return (this.session().streamProtocol ?? 0) >= 1
  }

  private send(frame: Parameters<typeof sendToClient>[1]): void {
    sendToClient(this.session().ws, frame)
  }

  private copy(entry: SynthAssistantEntry, origin: Origin): void {
    this.log(entry)
    const { id } = entry.message
    const waiting = this.waiting.get(id)
    if (!entry.__streaming) {
      if (waiting) clearTimeout(waiting.timer)
      this.waiting.delete(id)
      return streamEntry(this.session(), entry, false, origin)
    }
    if (waiting) {
      streamEntry(this.session(), entry, true, origin)
      waiting.latest = entry
      return
    }
    streamEntry(this.session(), entry, false, origin)
    const timer = setTimeout(() => {
      const latest = this.waiting.get(id)?.latest
      this.waiting.delete(id)
      if (latest && !this.isCurrent()) streamEntry(this.session(), latest, false, origin)
    }, OLD_CLIENT_PAUSE_MS)
    this.waiting.set(id, { timer })
  }

  private log(entry: SynthAssistantEntry): void {
    this.sent++
    const { content } = entry.message
    if (content.length && entry.__streaming && this.sent % LOG_EVERY) return
    infoLog('[streaming] WS push', {
      sessionId: this.sessionId,
      seq: this.sent,
      messageId: entry.message.id,
      streaming: entry.__streaming,
      contentLen: content.length,
      sidechain: !!entry.isSidechain,
    })
  }
}

interface LiveStreamSource {
  /** The CLI's environment; its requests are pointed at the proxy here. */
  env: Record<string, string>
  developmentCli: ReturnType<typeof devCli>
  session: () => PtySession
  onUsage: NativeMitmOptions['onUsage']
  compaction: NativeMitmOptions['compaction']
}

/** Undefined when the token switched it off, or when it did not start: the CLI
 *  then talks to its server directly, and the chat shows stored rows only. */
export async function startLiveStream(launch: EngineLaunch, source: LiveStreamSource): Promise<LiveStream | undefined> {
  const { config, sessionId, signal, tokenId } = launch
  try {
    const settings = await startupStep(signal, 'Reading streaming settings', () => getStreamingSettings(tokenId))
    if (!claudeStreamingEnabled(settings, source.developmentCli)) {
      infoLog('[streaming] disabled for token (skipping proxy)', { sessionId, tokenId })
      return undefined
    }
    const proxy = await startupStep(
      signal,
      'Starting streaming proxy',
      () =>
        startClaudeNetworkProxy(source.env, {
          ptySessionId: sessionId,
          onUsage: source.onUsage,
          cliConversationId: config.resumeConversationId ?? undefined,
          // Without it the side-quest heuristic hides every Haiku turn of the main thread.
          mainModel: config.model,
          compaction: source.compaction,
          onToolUse: (id, rules, agent) => noteToolContext(source.session(), id, rules, agent),
          ...new LiveAnswerFrames(sessionId, source.session, settings).handlers,
        }),
      (started) => started.stop(),
    )
    infoLog('[streaming] proxy started', { sessionId, port: proxy.port, upstream: claudeUpstreamProxy() || 'direct' })
    return proxy
  } catch (err) {
    warnLog('[streaming] proxy failed to start (CLI continues without live capture)', {
      sessionId,
      error: String(err),
    })
    return undefined
  }
}
