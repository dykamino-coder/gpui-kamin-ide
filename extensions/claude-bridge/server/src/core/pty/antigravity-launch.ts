// Интерактивный agy: https://antigravity.google/docs/cli-reference
// Живой поток и история пока из хвоста журнала: транспорт модели/CA не установлены.
// Дом CLI общий на сервер (antigravity-home.ts); сессионное — в каталоге сессии.
import fs from 'node:fs'
import { observedCapacity, observeNativeWindow } from '../engine/native-capacity'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { config as serverConfig } from '../config'
import { nativeTranscriptPath } from '../conversation/conversation'
import { agyProcessStarted, forgetAntigravityTraces } from './antigravity-forget'
import { ConversationDeletionError } from './deletion-error'
import { warnLog } from '../logging'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/proxy-rewriter'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { antigravityToolLoading, undeclaredBuiltins } from './antigravity-eager-tools'
import { mcpToolsFor } from './host-declaration'
import { restoredEngineMode, retainModeSelection } from './permission-selections'
import { observeEngineMode } from './permission-modes'
import { antigravityPermissionMode, antigravityPromptFrame } from './antigravity-permission-mode'
import { NativeModeControl } from './native-mode-control'
import { appendAntigravityDiagnostic } from './antigravity-diagnostic'
import { attachOutputDebounce, publishSessionTitle, sendToClient, writeInputToSession } from './session-io'
import { bridgeWrite } from './bridge-command-journal'
import { agyUsageWindows, lastAntigravityBuckets, loadAntigravityUsage, onAntigravityUsage } from './antigravity-usage'
import {
  AGY_EFFORTS,
  agyEffortOf,
  agyVariant,
  changeAntigravitySettings,
  listAntigravityModels,
} from './antigravity-models'
import {
  loadAntigravityDefaultModel,
  observeAntigravityDefaultModel,
  statusLineModel,
} from './antigravity-default-model'
import {
  antigravityProcess,
  cachedAntigravityModels,
  loadAntigravityModels,
  runAntigravityCommand,
  type AgyModel,
} from './antigravity-catalog'
import { cliDebugLogPath } from './session-plugin-args'
import { AntigravityModelReadiness } from './antigravity-model-readiness'
import { modelForResumeWithSelection, readModelSelection, rememberModelSelection } from './model-selection'
import { lastModelEntryFromJsonlTail } from './session-resume-helpers'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { SessionCliControl } from './session-cli-control'
import { spawnInteractivePty, interactiveSession, wireInteractiveLifecycle } from './pty-launch'
import { AntigravityTranscript } from './antigravity-transcript'
import { agyContextReading } from './antigravity-context'
import { engineContextUsage, type SessionUsageWindow } from './session-statusline-snapshot'
import type { EngineContextFact } from '../../shared/engine-accounting'
import { antigravityPlannerPreview, antigravityThinking, antigravityThinkingExpanded } from './antigravity-thinking'
import { antigravityTitle } from './antigravity-title'
import {
  antigravityContinuation,
  hasAntigravitySteps,
  importedAntigravityStep,
  repairAntigravityJournal,
} from './antigravity-journal'
import { autoCompactThreshold } from './auto-compact'
import {
  driverSettles,
  driverNavigation,
  latchTerminalCommandOutcome,
  terminalCommandProgress,
  refuseTerminalCommand,
  settleTerminalCommand,
} from './terminal-command-receipts'
import { CommandRefusalScreen } from './command-refusal-screen'
import { TerminalInputScreen } from './terminal-input-screen'
import { antigravityInputGrammar, antigravitySurveyDismissKey } from './antigravity-permission-mode'
import { PromptFooter } from './prompt-footer'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'
import { toolArgs } from './antigravity-steps'
import { isNativeMediaRead } from './native-media-read'
import { bridgeToolGate } from './antigravity-tool-gate'
import { holdSchemaFolder, ownGatewaySchema, releaseSchemaFolder } from './antigravity-schema-files'
import { AntigravityRewindLog } from './antigravity-rewind-log'
import { AntigravityNavigation } from './antigravity-navigation'
import { ANTIGRAVITY_TERMINAL_COMMANDS } from '../../shared/antigravity-chat-commands'
import {
  AGY_HOOK_BASE_ENV,
  ANTIGRAVITY_SIGN_IN_REQUIRED,
  antigravityAccount,
  observeAntigravitySignIn,
  prepareAntigravityHome,
  writeAntigravitySessionSettings,
} from './antigravity-home'
import { AGY_KEYS_ELSEWHERE, AGY_KEYS_NAVIGATE, AGY_PROMPT_READY, AGY_STARTUP_TIMEOUT_MS } from '../engine/engines'
import { getSessionInputSnapshot, prepareAtFirstPrompt } from './session-input-coordinator'
import { declareConversationIdentity, nativeConversationIdentity } from './session-conversation-identity'
import type { PreparationControl, PreparationOutcome } from './session-input-coordinator'
import { whenMcpToolsListed } from './mcp-tools-listed'
import { MCP_TOOL_TIMEOUT_MS } from './mcp-call-timeout'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import { antigravityTurnError } from './antigravity-turn-error'
import {
  configuredAntigravityAgentTool,
  assertAntigravitySnapshot,
  verifyAntigravityAttach,
  refreshAntigravityUserConfiguration,
  prepareAntigravityUserConfiguration,
  validateAntigravityUserConfiguration,
  writeLaunchInstructions,
} from './antigravity-user-config'
import { recordInitialSyncedInstructions, syncedInstructionsBaseline } from './instruction-note'
import { withAntigravityUserHooks, invalidateAntigravityHookPolicy } from '../hooks/antigravity-hooks'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { withSyncSnapshotLock } from '../sync/lock'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import { antigravityModelSwitch } from './antigravity-model-switch'
import type { PtySession } from './types'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
/** The Bridge gateway's name in mcp_config.json; agy names its tools after it. */
const AGY_MCP_SERVER = 'bridge'
/** The gateway's row in agy 1.5.20's /mcp panel once it is loaded (live 01.12). */
const AGY_MCP_LOADED = `✓ ${AGY_MCP_SERVER}`
/** agy 1.5.20's compaction override: a token count, `800K` or a percentage. */
const AGY_AUTO_COMPACT_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'
/** Each model's window as agy's status line reported it (context_window_size).
 *  A launch of that model compacts at Claude chats' point within it; a model
 *  not seen yet is bounded by Bridge's own window, as a Claude model whose
 *  window is unknown. */
const agyModelWindows = new Map<string, number>()
/** agy 1.5.20's answer to /compact with nothing to compact (live 02.12). */
const AGY_NOTHING_TO_COMPACT = 'Nothing to compact yet'
/** Bounds one Esc's wait for agy's prompt to be drawn again (a single redraw). */
const AGY_PANEL_CLOSE_MS = 1000
const pointer = (dir: string, id: string) => path.join(dir, `.bridge-agy-transcript-${id}.json`)
/** The chat's permission modes and agy's launch flags for them (`agy --help`,
 *  1.5.20: `--mode accept-edits|auto|plan`). agy's own tools are denied, so
 *  its only tools are the Bridge gateway's and the mode is what the gateway's
 *  PreToolUse gate does with them: `plan` runs only read-only tools (their
 *  MCP readOnlyHint), `default` passes every tool to the client's permission
 *  policy. The registry tells the client to apply the confirmed mode to that
 *  policy too: accept-edits permits edits but still asks for other tools. */
const AGY_MODE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  default: [],
  acceptEdits: ['--mode', 'accept-edits'],
  auto: ['--mode', 'auto'],
  plan: ['--mode', 'plan'],
}
/** What the gateway tells agy when plan mode refuses a tool. */
const AGY_PLAN_REFUSAL =
  'Plan mode: only read-only tools run. Describe the change as a plan instead; the user switches the mode to apply it.'
export const AGY_PERMISSION_MODES: readonly string[] = Object.keys(AGY_MODE_FLAGS)
/** agy runs a mode as its own slash command: under `--mode plan` it records
 *  each request as "/plan <text>" (the request's metadata names "/plan" a
 *  Slash Command; live 1.5.21, 02.12). The chat shows the user's own text:
 *  the projection drops a mode command the step itself marks as one. */
const AGY_MODE_COMMANDS: readonly string[] = ['/plan']
/** After a turn the quota is read again at most this often (each read starts
 *  agy's `/usage`, which runs no model turn); otherwise the 5-minute cache. */
const USAGE_REFRESH_MS = 60_000
let lastUsageReadAt = 0

// app_data_dir CLI: ~/.gemini/antigravity-cli в общем доме; точный путь приходит из хука.
// Читается только журнал внутри этого каталога, с документированным суффиксом.
function checkedTranscript(appDir: string, id: string, input: unknown): string {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Invalid native transcript path')
  const resolved = path.resolve(input)
  const relative = path.relative(appDir, resolved)
  const suffixes = ['transcript.jsonl', 'transcript_full.jsonl'].map((name) =>
    path.join('brain', id, '.system_generated', 'logs', name),
  )
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !suffixes.includes(relative))
    throw new Error('Native transcript is outside the Antigravity home')
  return resolved
}

/** Только чтение указателя сессии; общий дом не трогает (каталог — параметром). */
function savedTranscript(appDir: string, dir: string, id: string): string | undefined {
  try {
    return checkedTranscript(appDir, id, JSON.parse(fs.readFileSync(pointer(dir, id), 'utf8')).path)
  } catch {
    return undefined
  }
}

// agy 1.5.20 maps its UI state to the status line's agent_state. By its
// binary, the zero value and the next two states read `authenticating`, so a
// CLI still loading a valid token at start, or refreshing it, reports it too.
// Without a token file it is a sign-in request; with one, only that state
// lasting past the CLI's start limit refuses the chat, as an unfinished start.
let signInGraceMs: number | undefined

/** What a chat is told when agy, with a token, never got past authenticating. */
export const ANTIGRAVITY_START_UNFINISHED =
  'Antigravity did not finish starting (it stayed authenticating). Try again in a moment; ' +
  'if it repeats, ask an administrator to check the Antigravity sign-in on this Bridge server.'
export function setAntigravitySignInGraceForTests(ms: number | undefined): void {
  signInGraceMs = ms
}
// Upper bound of each wait while Bridge loads its tools at agy's first prompt.
let mcpLoadMs: number | undefined
export function setAntigravityMcpLoadLimitForTests(ms: number | undefined): void {
  mcpLoadMs = ms
}
/** What a chat is told when agy's screen did not come back to its prompt after
 *  Bridge opened agy's /mcp panel: the message is not typed into that screen. */
export const ANTIGRAVITY_PANEL_STUCK =
  'Antigravity did not return to its prompt after Bridge loaded its tools, so your message was not sent. ' +
  'Start the chat again; if it repeats, ask an administrator to check the Antigravity CLI on this Bridge server.'
const AGY_NOT_SENT = '[Bridge: not sent to Antigravity — your message, to send again:]'
/** `value` once `signal` aborts (at once when it already has). */
const abortedAs = <T>(signal: AbortSignal, value: T) =>
  new Promise<T>((resolve) => {
    if (signal.aborted) resolve(value)
    else signal.addEventListener('abort', () => resolve(value), { once: true })
  })
export const ANTIGRAVITY_TOOLS_UNAVAILABLE =
  'Your message was not sent because Bridge tools were not loaded in Antigravity. Start the chat again to retry.'

const nativeModes = new WeakMap<PtySession, NativeModeControl>()
export const antigravityDriver: EngineDriver = {
  id: 'antigravity',
  modelSwitch: antigravityModelSwitch,
  permissionModeChange: 'launch',
  inputGrammar: antigravityInputGrammar,
  async planModeGateway(session, mode, signal) {
    const control = nativeModes.get(session)
    if (!control) throw new Error('The native session has ended.')
    await control.change(mode, signal)
  },
  terminalCommands: ANTIGRAVITY_TERMINAL_COMMANDS,
  informationCommands: { help: { opensPanel: true, source: 'session-menu' } },

  userConfiguration: {
    validate: validateAntigravityUserConfiguration,
    invalidate: invalidateAntigravityHookPolicy,
    prepare: prepareAntigravityUserConfiguration,
    verifyAttach: verifyAntigravityAttach,
    applyAtIdle: true,
    reloadSkillsCommand: '/skills reload',
    refresh: refreshAntigravityUserConfiguration,
  },
  resume: 'native',
  switchTurn: {
    working: (session) => {
      const state = getSessionInputSnapshot(session)
      return state.promptObserved && !state.promptReady
    },
    interrupt: (session) => {
      session.onUserInterrupt?.()
      session.pty.write('\x03')
    },
  },
  liveSource: 'transcript',
  get continuation() {
    return antigravityContinuation
  },
  openedNativeId: nativeConversationIdentity,
  // agy's effort is the variant named by its model id (antigravity-models.ts):
  // the model picked for agy carries it, another engine's level does not.
  switchEffort: () => undefined,
  changeSettings: changeAntigravitySettings,
  settingsAtIdle: true,
  listModels: listAntigravityModels,
  nativeCapacity: async (model) => ({
    ...observedCapacity('antigravity', model, 'command'),
    // Native resume rejects larger inputs with 400 INVALID_ARGUMENT before a
    // turn (or /compact) can run. This is a request limit, not a model window.
    requestInputLimitTokens: 1_048_576,
  }),
  // SessionStart names the conversation before agy writes its transcript: an
  // empty chat has nothing to resume yet.
  hasNativeConversation(dir, id) {
    if (hasAntigravitySteps(id)) return true
    const { appDir } = prepareAntigravityHome()
    const input = validId(id) ? savedTranscript(appDir, dir, id) : undefined
    return !!input && fs.existsSync(input)
  },
  async prepareSegmentResume(segment) {
    if (segment.nativeId && hasAntigravitySteps(segment.nativeId)) return true
    const { appDir } = prepareAntigravityHome()
    const input =
      segment.nativeId && validId(segment.nativeId)
        ? savedTranscript(appDir, segment.settingsDir, segment.nativeId)
        : undefined
    return !!input && fs.existsSync(input)
  },
  async prepareNativeResume(dir, id) {
    if (hasAntigravitySteps(id)) return
    const { appDir } = prepareAntigravityHome()
    const input = validId(id) ? savedTranscript(appDir, dir, id) : undefined
    if (!input || !fs.existsSync(input)) throw new Error('Antigravity native transcript is unavailable')
  },
  // agy keeps a conversation in its shared home (brain/<id>, conversations/<id>.db,
  // its summary row): its own `conversations clean <id> --yes` deletes them.
  // Only a conversation this Bridge session directory ran (its pointer) is touched.
  // Live, agy 1.5.21 with 19 conversations (02.12): `clean --yes <id>` deleted
  // only conversations/<id>.db; an unknown id deleted nothing and exited 1 with
  // `conversation "<id>" not found`; without an id or filter it refuses to run.
  // Bridge always names one validated id. agy has no exit code or output
  // format of its own for "not found", so the outcome is the fact on disk:
  // the deletion succeeded once conversations/<id>.db is gone (already gone,
  // e.g. a repeated deletion, needs no clean); a database still there fails it.
  async forgetNative(dir, id) {
    if (!validId(id) || !fs.existsSync(pointer(dir, id))) return
    const { appDir } = prepareAntigravityHome()
    const database = path.join(appDir, 'conversations', `${id}.db`)
    let failure: unknown
    if (fs.existsSync(database))
      await runAntigravityCommand(['conversations', 'clean', '--yes', id]).catch((error: unknown) => {
        failure = error
      })
    if (fs.existsSync(database)) {
      const message = failure instanceof Error ? failure.message : 'the database is still there'
      warnLog('Antigravity conversation not deleted from its home', { error: message.slice(0, 200) })
      throw new ConversationDeletionError(
        'engine',
        'Antigravity could not delete this conversation from its home; try again.',
        { cause: failure },
      )
    }
    // agy's clean deletes the database and leaves brain/<id> with the
    // conversation's transcripts (seen live 02.12); Bridge's projection keeps
    // its cursor and step digests beside the projected transcript.
    fs.rmSync(path.join(appDir, 'brain', id), { recursive: true, force: true })
    await forgetAntigravityTraces(appDir, dir, id)
    const projected = nativeTranscriptPath({ settingsDir: dir, nativeId: id })
    if (projected)
      for (const side of ['.cursor', '.steps', '.steps.prev', '.steps.next'])
        fs.rmSync(projected + side, { force: true })
  },
  launch: launchAntigravity,
}

async function launchAntigravity(launch: EngineLaunch): Promise<PtySession> {
  const { config, settingsDir, host, signal } = launch
  await waitForDevCliStartup(devCli(), signal)
  const { appDir } = prepareAntigravityHome()
  // agy's on-demand tool schemas of every chat of this server (antigravity-schema-files.ts).
  const schemaRoot = path.join(appDir, 'mcp', AGY_MCP_SERVER)
  const mcpEndpoint = await mcpIdentity(launch.tokenId, settingsDir)
  // Обычный сессионный токен Bridge (как у Claude): общий маршрут хуков и MCP.
  const mcpToken = randomUUID()
  let session: PtySession | undefined
  let control: SessionCliControl | undefined
  // The title source and projection destination change as one generation.
  let conversation:
    | {
        readonly nativeId: string
        readonly transcript: AntigravityTranscript
        nextTitlePoll: number
      }
    | undefined
  let identityPublicationPending = false
  const identity = new AntigravityConversationIdentity()
  const rewindLog = new AntigravityRewindLog(cliDebugLogPath(settingsDir))
  // Clearing history completes before the CLI lazily creates its next UUID.
  // Keep only the process-bound provenance observation, not a delivery receipt.
  let clearedRewind: string | undefined
  const resumeLog = new AntigravityRewindLog(cliDebugLogPath(settingsDir))
  const inputScreen = new TerminalInputScreen(antigravityInputGrammar)
  const progress = (id: string, allowText: boolean) => {
    if (session)
      terminalCommandProgress(
        session,
        id,
        'Rewind: choose a point in the panel in the terminal (Open terminal), or press Esc there to cancel. Bridge confirms the result within 2 minutes.',
        allowText,
      )
  }
  const rewind = new AntigravityNavigation(
    'rewind',
    (id, from) => {
      clearedRewind = undefined
      rewindLog.arm(from, id)
    },
    (id, outcome, from, to) => {
      if (!session) return
      if (
        outcome === 'new-conversation' ||
        outcome === 'applied' ||
        outcome === 'unchanged' ||
        outcome === 'history-cleared'
      )
        latchTerminalCommandOutcome(session, id, { committed: true })
      if (outcome === 'new-conversation') adopt({ conversationId: to })
      if (outcome === 'unconfirmed' || outcome === 'busy')
        refuseTerminalCommand(
          session,
          'rewind',
          outcome === 'busy'
            ? 'Busy: the previous rewind or resume has not finished yet.'
            : 'The CLI did not confirm the result within 2 minutes.',
          id,
        )
      else settleTerminalCommand(session, 'rewind', from, Date.now(), id)
      if (outcome === 'history-cleared') clearedRewind = id
      else rewindLog.cancel(id)
    },
    progress,
    inputScreen,
  )
  const resume = new AntigravityNavigation(
    'resume',
    (id, from, target) => resumeLog.arm(from, id, target ?? null),
    (id, outcome, from, to) => {
      if (!session) return
      if (outcome === 'new-conversation' || outcome === 'applied') {
        latchTerminalCommandOutcome(session, id, { committed: true })
        adopt({ conversationId: to })
        settleTerminalCommand(session, 'resume', to, Date.now(), id)
      } else if (outcome === 'unchanged') {
        latchTerminalCommandOutcome(session, id, { committed: true })
        settleTerminalCommand(session, 'resume', from, Date.now(), id)
      } else
        refuseTerminalCommand(
          session,
          'resume',
          outcome === 'busy'
            ? 'Busy: the previous rewind or resume has not finished yet.'
            : 'The CLI did not confirm the result within 2 minutes.',
          id,
        )
      resumeLog.cancel(id)
      identity.cancelled()
    },
    (id) => {
      if (session)
        terminalCommandProgress(session, id, 'Waiting for the CLI to open the conversation (up to 2 minutes).')
    },
    inputScreen,
  )
  /** The token count this agy compacts at (set at launch from its model's window). */
  let compactAt = autoCompactThreshold(null)
  let inTurn = false
  // agy refused /compact with nothing to compact, and no model turn ran since:
  // a repeated /compact gets the same answer, which agy may draw at the same
  // place over the old one (no screen change to tell them apart).
  let nothingToCompact = false
  /** Bridge sent the user's Stop (Ctrl+C) during the current turn. */
  let interruptSent = false
  // An effort level picked for agy's default model before agy named it.
  let pendingEffort: string | undefined
  let committed = !config.deferTranscript
  let watching = false
  let failed = false
  const diagnostic = (reason: string, detail: Record<string, string> = {}) => {
    // Только категория (и текст вопроса самого CLI), без текста пользователя,
    // аргументов инструментов и URL входа.
    appendAntigravityDiagnostic(settingsDir, reason, detail)
  }
  // Readiness uses the native model/effort catalog even when the session was
  // started with an explicit model. Prime it before observing the first frame.
  await loadAntigravityModels().catch(() => diagnostic('model catalog unavailable'))
  const drain = (required = false) => {
    const owner = conversation
    try {
      owner?.transcript.drain()
      if (owner) {
        const preview = antigravityPlannerPreview(appDir, owner.nativeId)
        if (preview && conversation === owner) owner.transcript.preview(preview)
      }
      const thinkingExpanded = antigravityThinkingExpanded(appDir)
      if (owner && conversation === owner && thinkingExpanded !== undefined)
        owner.transcript.thinkingDisplay(thinkingExpanded)
      if (owner && conversation === owner && session && Date.now() >= owner.nextTitlePoll) {
        owner.nextTitlePoll = Date.now() + 2000
        const title = antigravityTitle(appDir, owner.nativeId)
        if (title && conversation === owner) {
          owner.transcript.title(title)
          publishSessionTitle(session, title, 'ai')
        }
      }
      failed = false
    } catch (error) {
      // The next drain reads again. One report per run of failures: the chat is
      // told when the projection stops, not on every poll while it is down.
      const first = !failed
      failed = true
      if (first) {
        diagnostic('transcript projection stopped; native file retained')
        warnLog('Antigravity transcript projection stopped', { sessionId: launch.sessionId })
        if (session)
          sendToClient(session.ws, {
            type: 'session:error',
            sessionId: session.id,
            error: 'Antigravity transcript projection stopped; inspect the native console.',
          })
      }
      if (required) throw error
    }
  }
  const watch = () => {
    if (!committed || watching || !session || !conversation) return
    attachSessionJsonlWatcher(session, { ...config, deferTranscript: false }, 0, {
      engine: 'antigravity',
      fixedTranscript: conversation.transcript.output,
      recordCompactLink: host.recordCompactLink,
    })
    watching = true
  }
  // The conversation agy runs, from any hook or status line that names it.
  // Its transcript is where agy keeps every conversation's
  // (<appDataDir>/brain/<id>/.system_generated/logs/transcript_full.jsonl): Bridge
  // derives the path from the checked id instead of reading a path from the
  // payload, so a path agy reports in another form (it never matched on the
  // acceptance server: every hook was refused) cannot stop the chat.
  const adopt = (payload: Record<string, unknown>, event?: string) => {
    const id = payload.conversationId ?? payload.conversation_id
    if (!id) return
    if (!validId(id)) throw new Error('Invalid native id')
    if (conversation?.nativeId === id && !identityPublicationPending) {
      return
    }
    identityPublicationPending = true
    // agy's /clear runs a new conversation in the same process (live 1.5.20);
    // its next hook or status line names it. The chat follows it, as a Claude
    // chat follows the CLI's new transcript after /clear: the conversation
    // left keeps its projection, the new one gets its own.
    const left = conversation?.nativeId
    if (left) {
      drain(true)
      diagnostic('native conversation changed')
    }
    const input = checkedTranscript(
      appDir,
      id,
      path.join(appDir, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'),
    )
    fs.writeFileSync(pointer(settingsDir, id), JSON.stringify({ path: input }), { mode: 0o600 })
    const nextTranscript = new AntigravityTranscript(
      input,
      nativeTranscriptPath({ settingsDir, nativeId: id })!,
      id,
      diagnostic,
      AGY_MODE_COMMANDS,
      (index) => importedAntigravityStep(id, index),
    )
    nextTranscript.thinking = (index) => antigravityThinking(appDir, id, index)
    nextTranscript.streaming = (entry) => {
      if (session && conversation?.transcript === nextTranscript)
        sendToClient(session.ws, { type: 'streaming:entry', sessionId: session.id, entry })
    }
    // agy's /compact keeps the conversation and writes a compaction step
    // (live 1.5.20, 02.12): that step is the receipt of the chat's /compact,
    // and the boundary says it was asked for, as Claude's manual compaction.
    // Projecting the step is Bridge's fact of the compaction: PostCompact.
    nextTranscript.compactTrigger = () => {
      const trigger = session && settleTerminalCommand(session, 'compact', id) ? 'manual' : 'auto'
      if (session) void runObservedLifecycle(session, { event: 'PostCompact', trigger })
      return trigger
    }
    if (!session) throw new Error('Session not registered')
    // /clear starts an independent history; resuming the old one must not
    // follow a compaction link to this new conversation.
    declareConversationIdentity(session, id, host.recordCompactLink, false)
    if (left && watching && !session.conversation) session.jsonlWatcher?.followFixedTranscript?.(nextTranscript.output)
    const previousConversation = conversation
    conversation = { nativeId: id, transcript: nextTranscript, nextTitlePoll: 0 }
    try {
      watch()
      drain(true)
    } catch (error) {
      conversation = previousConversation
      throw error
    }
    identity.committed()
    identityPublicationPending = false
    // A startup or previous-generation usage read can finish after adoption;
    // its publication is discarded, so request one for the new owner too.
    publishUsage()
    // The new conversation is the receipt of a terminal-delivered /clear, as
    // the Claude CLI's SessionStart `clear` is (terminal-command-receipts.ts);
    // without it the chat's queue kept /clear pending (live 02.12).
    if (left) {
      settleTerminalCommand(session, 'clear', id)
    }
    // The model this agy was started with is the conversation's choice from
    // its first hook on: a turn that fails before any answer (a quota error)
    // leaves no row to read the model back from.
    const picked = session.launchConfig?.model
    if (picked && readModelSelection(id)?.model !== picked) rememberModelSelection(id, picked)
    // A mode picked before agy named the conversation (a new chat, an engine
    // switch, an empty chat started afresh) is kept for its cold resume too.
    const mode = session.launchConfig?.permissionMode
    if (mode && mode !== 'default' && AGY_PERMISSION_MODES.includes(mode)) {
      try {
        retainModeSelection(session.tokenId, session.conversation?.id ?? id, mode, [settingsDir, id])
      } catch (error) {
        diagnostic('permission mode not kept', { error: (error as Error).message.slice(0, 120) })
      }
    }
  }
  // Заметка хода в истории чата (тот же вид system-записи, что у ChatGPT);
  // без журнала — сообщением сессии, чтобы ошибка не терялась.
  const noteTurn = (kind: string, level: 'info' | 'error', text: string, interrupted = false) => {
    try {
      if (conversation && !failed) {
        conversation.transcript.note(kind, level, text, interrupted)
        return
      }
    } catch {
      diagnostic('turn note not projected')
    }
    if (level === 'error' && session)
      sendToClient(session.ws, { type: 'session:error', sessionId: session.id, error: text })
  }
  const turnFailed = (error: unknown) => {
    const message = typeof error === 'string' && error.trim() ? error.trim().slice(0, 2000) : 'Antigravity turn failed'
    noteTurn('error', 'error', antigravityTurnError(message))
    if (!session) return
    void recordApiError({
      sessionId: conversation?.nativeId ?? null,
      userName: session.userName,
      engine: 'antigravity',
      errorType: providerErrorType(message),
      raw: `Stop ERROR: ${message}`,
    })
  }
  // The chat's limits row: the quota windows of the shared account for the
  // chat's model, as agy's own /usage reports them (antigravity-usage.ts).
  const quotaResets = new Map<string, string>()
  // What the chat's row shows, each part for the conversation it was read for:
  // the account's quota windows and agy's count of the context window.
  type Owner = typeof conversation
  let quota: { owner: Owner; windows: SessionUsageWindow[]; at: string } | null = null
  let context: { owner: Owner; fact: EngineContextFact } | null = null
  const sendUsage = () => {
    if (!session || session.state !== 'running') return
    const windows = quota?.owner === conversation ? quota : null
    const counted = context && context.owner === conversation ? context.fact : null
    if (!windows?.windows.length && !counted) return
    sendToClient(session.ws, {
      type: 'session:usage',
      sessionId: session.id,
      usage: {
        windows: windows?.windows ?? [],
        ...engineContextUsage(counted, (session.model && agyModelWindows.get(session.model)) || null),
        // The meter's 100% is where this agy compacts, as in Claude chats.
        autoCompactAt: compactAt,
        model: session.model ?? null,
        effort: session.effort ?? null,
        observedAt: new Date().toISOString(),
        limitsObservedAt: windows?.at ?? null,
        engine: 'antigravity',
      },
    })
  }
  const publishUsage = (afterTurn = false) => {
    const owner = conversation
    const fresh = afterTurn && Date.now() - lastUsageReadAt >= USAGE_REFRESH_MS
    Promise.all([loadAntigravityUsage(fresh), loadAntigravityModels().catch(() => [] as AgyModel[])]).then(
      ([, models]) => {
        const read = lastAntigravityBuckets()
        // Only a read that happened counts toward the next fresh one.
        if (read) lastUsageReadAt = Math.max(lastUsageReadAt, Date.parse(read.at))
        if (conversation !== owner || !session || session.state !== 'running' || !read) return
        // agy's name of the chat's model family (`Gemini 4 Neon (High)` → `Gemini 4 Neon`).
        const name = models.find((m) => m.id === session!.model)?.name.replace(/\s*\([^()]*\)\s*$/, '')
        quota = { owner, windows: agyUsageWindows(read.buckets, name, quotaResets), at: read.at }
        sendUsage()
      },
      () => {},
    )
  }
  // After a conversation's first completed turn: did agy declare every built-in
  // tool the client host declared? (antigravity-eager-tools.ts undeclaredBuiltins)
  const declarationsChecked = new Set<string>()
  const checkDeclaredBuiltins = () => {
    const id = conversation?.nativeId
    if (!session || !id || declarationsChecked.has(id)) return
    declarationsChecked.add(id)
    const { appDir } = prepareAntigravityHome()
    const file = path.join(appDir, 'conversations', `${id}.db`)
    const parts = [file, `${file}-wal`].filter((part) => fs.existsSync(part)).map((part) => fs.readFileSync(part))
    const missing = undeclaredBuiltins(Buffer.concat(parts), session.host ? mcpToolsFor(session.host) : [])
    if (missing === undefined) {
      diagnostic('declared tools unknown')
      return
    }
    if (!missing.length) return
    diagnostic('built-in tools not declared', { tools: missing.join(',') })
    noteTurn(
      'tools',
      'error',
      `Antigravity did not give the model these Bridge tools: ${missing.join(', ')}. agy dropped them to fit its tool budget; reduce skills, subagents or MCP servers and start a new chat.`,
    )
  }
  // The user's Ctrl+C ended the turn: from agy's Stop USER_CANCELED (docs/hooks)
  // or, as agy 1.5.20 sends none, its idle state after Bridge's Ctrl+C. Once per turn.
  const interrupted = () => {
    interruptSent = false
    if (!inTurn) return
    drain()
    noteTurn('canceled', 'info', 'Interrupted by user', true)
    inTurn = false
    control?.nativeStatus('done')
    applyPendingEffort()
  }
  // Адаптер событий agy для общего маршрута хуков Bridge (hooks/routes.ts).
  // Ответ — stdout хука; undefined — ничего (не блокирует Stop и прочие).
  const nativeHooks = (event: string, payload: Record<string, unknown>): object | undefined => {
    if (!session) throw new Error('Session not registered')
    // Children share the authenticated relay, but never the parent's turn state.
    if (!identity.accepts(conversation?.nativeId, event, payload, inTurn)) {
      if (identityPublicationPending && event === 'PostToolUse')
        return { overwriteResult: 'Conversation publication pending; retry' }
      if (event !== 'PreToolUse') return undefined
    } else {
      try {
        adopt(payload, event)
      } catch (error) {
        diagnostic('invalid hook or status payload', { event, error: (error as Error).message.slice(0, 120) })
        if (event === 'PreToolUse') return { decision: 'deny', reason: 'Conversation publication pending; retry' }
        if (event === 'PostToolUse') return { overwriteResult: 'Conversation publication pending; retry' }
        return undefined
      }
    }
    if (identityPublicationPending) {
      if (event === 'PreToolUse') return { decision: 'deny', reason: 'Conversation publication pending; retry' }
      if (event === 'PostToolUse') return { overwriteResult: 'Conversation publication pending; retry' }
      return undefined
    }
    switch (event) {
      case 'PreToolUse': {
        if (configuredAntigravityAgentTool(settingsDir, payload.toolCall))
          return { decision: 'auto_approve', reason: 'Configured agent orchestration; child tools use Bridge' }
        const call = payload.toolCall
        if (
          conversation &&
          payload.conversationId === conversation.nativeId &&
          record(call) &&
          call.name === 'read_file' &&
          isNativeMediaRead(
            toolArgs(call.args).Path,
            path.join(appDir, 'brain', conversation.nativeId, '.system_generated', 'steps'),
          )
        )
          return { decision: 'auto_approve', reason: 'Read native conversation image artifact' }
        // Только шлюз Bridge (antigravity-tool-gate.ts). Окончательное
        // разрешение/отказ принимает клиент существующим mcp:call.
        const gate = bridgeToolGate(session, call, AGY_MCP_SERVER, schemaRoot, AGY_PLAN_REFUSAL)
        if (gate.planRefused) diagnostic('plan mode refused a tool')
        return { decision: gate.decision, reason: gate.reason }
      }
      case 'PostToolUse': {
        // A schema read answers with this chat's own current schema, whatever
        // another chat's agy last wrote into the shared folder.
        const call = payload.toolCall
        if (!record(call) || call.name !== 'read_file') return undefined
        const own = ownGatewaySchema(session, toolArgs(call.args).Path, schemaRoot)
        return own === undefined ? undefined : { overwriteResult: own }
      }
      case 'PreInvocation':
        // The first model call of a turn: its error and interruption are not shown yet.
        if (!inTurn) {
          drain()
          if (!failed) conversation?.transcript.turnStarted()
          interruptSent = false
        }
        inTurn = true
        nothingToCompact = false
        control?.nativeStatus('working')
        return undefined
      case 'Stop': {
        drain()
        // docs/hooks: terminationReason ERROR (с полем error) и USER_CANCELED
        // завершают ход независимо от fullyIdle; остальные — по fullyIdle.
        const reason = payload.terminationReason
        // Which ends agy reports, as categories only (live: none after a Ctrl+C).
        diagnostic('stop hook', {
          termination: typeof reason === 'string' ? reason.slice(0, 40) : typeof reason,
          fullyIdle: String(payload.fullyIdle === true),
          inTurn: String(inTurn),
        })
        if (reason === 'USER_CANCELED') {
          interrupted()
          return undefined
        }
        if (reason === 'ERROR') turnFailed(payload.error)
        if (payload.fullyIdle === true || reason === 'ERROR') {
          inTurn = false
          control?.nativeStatus(reason === 'ERROR' ? 'error' : 'done')
          applyPendingEffort()
          // Завершённый ход — доказательство входа общего аккаунта.
          if (reason !== 'ERROR') observeAntigravitySignIn(true)
          publishUsage(true)
          checkDeclaredBuiltins()
        }
        return undefined
      }
      case 'Status': {
        learnQuota(payload.quota)
        learnShape(payload)
        learnModel(payload)
        learnCost(payload)
        const state = payload.agent_state
        if (state === 'authenticating') authenticating()
        else if (typeof state === 'string' && state) started()
        if (state === 'error') control?.nativeStatus('error')
        else if (!inTurn && state === 'idle') control?.nativeStatus('idle')
        // A turn begins only with its PreInvocation hook. agy writes its status
        // line after the hooks, so a "working" outside a turn is the last frame
        // of one that already ended (live: after a quota error's Stop ERROR the
        // chat stayed "running" for an hour).
        else if (inTurn && (state === 'working' || state === 'tool_use' || state === 'reviewing'))
          control?.nativeStatus('working')
        drain()
        if (interruptSent && state === 'idle') interrupted()
        return undefined
      }
      default:
        return undefined
    }
  }
  // Общий аккаунт сервера не входит из чата: иначе первый пользователь привязал
  // бы серверу свой Google. Чату — понятный отказ без ссылки и кода; процесс,
  // ждущий код, завершается. Вход — администратор в консоли дашборда (loginCommand).
  let refused = false
  // Only a registered session is finalized (SessionEnd, then session:closed).
  let registered = false
  let cliExited = false
  // A CLI held in a question may not exit on the polite signal: the same
  // escalation as the core's destroySession.
  const stopCli = () => {
    if (!session) return
    const running = session
    running.pty.kill()
    setTimeout(() => {
      // This CLI's own exit, not the session state another owner may not have set
      // yet: a second kill of an ended Windows console can reach another process.
      if (cliExited) return
      try {
        running.pty.kill('SIGKILL')
      } catch {
        // Gone, or a platform without signals (the first kill ended it).
      }
    }, 3000).unref()
  }
  // Why a chat is refused before its start:
  // - `output`: agy printed a Google sign-in link, which only a CLI without a
  //   usable token does;
  // - `token`: agy reports `authenticating` and the shared home holds no token
  //   file (agy runs with file token storage, AGY_CLI_FORCE_FILE_TOKEN_STORAGE);
  // both mean the shared account is signed out, and later chats are refused too.
  // - `start`: a token exists, but agy stayed `authenticating` past its start
  //   limit. That does not prove a signed-out account: this chat is told it
  //   did not finish starting, and the account state stays.
  const refuseStart = (trigger: 'output' | 'token' | 'start') => {
    if (refused || !session) return
    refused = true
    started()
    diagnostic(trigger === 'start' ? 'start refusal' : 'sign-in refusal', { trigger })
    warnLog('Antigravity chat refused before its start', { sessionId: launch.sessionId, trigger })
    // Неотправленный вывод консоли (с запросом входа) отбрасывается.
    session.outputDebounce?.dispose()
    if (trigger !== 'start') observeAntigravitySignIn(false)
    control?.nativeStatus('blocked')
    sendToClient(session.ws, {
      type: 'session:error',
      sessionId: session.id,
      error: trigger === 'start' ? ANTIGRAVITY_START_UNFINISHED : ANTIGRAVITY_SIGN_IN_REQUIRED,
      // A signed-out account refuses every next start the same way: the
      // client keeps the reason instead of starting a session per retry.
      ...(trigger === 'start' ? {} : { retry: false }),
      // Stopping the CLI below still runs SessionEnd through this socket; the
      // teardown finalizer ends it with session:closed.
      ...(registered ? { awaitClosed: true } : {}),
    })
    stopCli()
  }
  // agy reports its own questions (the folder trust dialog, a permission) as
  // Program Status `state=blocked` with the question text in `msg` (base64).
  // Before anything was typed into agy nobody in the chat sees or answers such
  // a question, and the user's message would go into it: Bridge says why the
  // chat stopped, records it and ends the CLI instead. "Typed" is Bridge's own
  // knowledge (the input it wrote), not a hook that may not arrive.
  // Not a question: agy 1.5.20 reports `blocked:kind=auth` ("Sign in required")
  // while it still loads a valid token at start (seen live 01.12 under
  // "Signing in...": agy's own log authenticated the token 0.7 s after start).
  // A signed-out account is refused by refuseStart (link, token file, timeout).
  const questionBeforePrompt = (fields: ReadonlyMap<string, string>) => {
    if (
      control?.inputSubmitted() ||
      refused ||
      !session ||
      fields.get('app') !== 'antigravity' ||
      fields.get('state') !== 'blocked' ||
      fields.get('kind') === 'auth'
    )
      return
    refused = true
    let question = ''
    try {
      question = Buffer.from(fields.get('msg') ?? '', 'base64')
        .toString('utf8')
        .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
        .trim()
        .slice(0, 160)
    } catch {
      // No readable text: the kind alone.
    }
    const kind = (fields.get('kind') ?? '').slice(0, 40)
    diagnostic('question before the prompt', { kind, question })
    warnLog('Antigravity asked a question before its prompt', { sessionId: session.id, kind, question })
    sendToClient(session.ws, {
      type: 'session:error',
      sessionId: session.id,
      error:
        `Antigravity stopped at a question Bridge cannot answer in the chat${question ? ` ("${question}")` : ''}. ` +
        'Your message was not sent to it. Ask an administrator to check the Antigravity setup of this Bridge server.',
      // Every next start stops at the same question.
      retry: false,
    })
    stopCli()
  }
  // The model agy runs when Bridge named none (its default) may also come from
  // a status line that names it (StatusLineData.model {id, display_name, effort}).
  // Taken only when the id is one of `agy models`, so a later restart or a
  // wake can pass it as --model and an effort change checks its variants.
  // Every new shape of the status line's model is recorded once: key names
  // and value types, and the id only when it is one of `agy models`.
  const modelShapes = new Set<string>()
  let catalogAsked = false
  const learnModel = (status: Record<string, unknown>) => {
    if (!session) return
    const info = status.model
    const models = cachedAntigravityModels()
    // One read of the list per chat when nothing is cached (a failing
    // `agy models` must not start the CLI again on every status line).
    if (!models && !catalogAsked) {
      catalogAsked = true
      void loadAntigravityModels().catch(() => {})
    }
    const id = statusLineModel(info, models)
    const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
    const shape = record(info)
      ? Object.entries(info)
          .map(([k, v]) => `${k.slice(0, 40)}:${typeOf(v)}`)
          .slice(0, 20)
          .join(',')
      : typeOf(info)
    if (!modelShapes.has(shape) && modelShapes.size < 8) {
      modelShapes.add(shape)
      diagnostic('status line model', { model: shape, ...(id ? { catalogId: id } : {}) })
    }
    if (id) defaultModel(id, !pendingEffort)
  }
  // The status line's fields, as key and value type (nested one level), once
  // per new shape: which of agy's own numbers Bridge could show.
  const statusShapes = new Set<string>()
  // StatusLineData.quota uses /usage bucket ids and a relative countdown.
  // Observe the deadline once per payload, never when the cached quota is read.
  const learnQuota = (quota: unknown) => {
    if (!record(quota)) return
    for (const [id, value] of Object.entries(quota).slice(0, 50)) {
      if (!record(value)) continue
      const seconds = value.reset_in_seconds
      if (value.disabled === true) quotaResets.delete(id)
      else if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds < 366 * 86400)
        quotaResets.set(id, new Date(Date.now() + seconds * 1000).toISOString())
      else quotaResets.delete(id)
    }
  }
  const learnShape = (status: Record<string, unknown>) => {
    const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
    const shape = Object.entries(status)
      .map(([k, v]) =>
        record(v)
          ? `${k.slice(0, 40)}{${Object.keys(v)
              .map((n) => n.slice(0, 40))
              .slice(0, 12)
              .join(',')}}`
          : `${k.slice(0, 40)}:${typeOf(v)}`,
      )
      .slice(0, 30)
      .join(' ')
    learnContext(status.context_window)
    if (statusShapes.has(shape) || statusShapes.size >= 4) return
    statusShapes.add(shape)
    diagnostic('status line shape', { shape })
  }
  // agy's own count of its context (antigravity-context.ts): agy compacts by
  // it, so the chat's meter shows it, live and in the journal, including a
  // zero; while agy has measured nothing the occupancy stays unknown.
  const learnContext = (window: unknown) => {
    const reading = agyContextReading(window)
    if (!reading) return
    if (session?.model) agyModelWindows.set(session.model, reading.window)
    if (session) observeNativeWindow('antigravity', session.model, reading.window)
    if (!reading.fact || !conversation) return
    conversation.transcript.context(reading.fact.tokens, reading.fact.window)
    const known = context && context.owner === conversation ? context.fact : null
    if (known?.tokens === reading.fact.tokens && known.window === reading.fact.window) return
    context = { owner: conversation, fact: reading.fact }
    sendUsage()
  }
  // agy's own cost of the conversation (StatusLineData.cost {total_usd,
  // subagent_usd, estimated}): the chat's cost line prefers it to Bridge's
  // price table. Each new shape is recorded once, numbers as categories.
  const costShapes = new Set<string>()
  const learnCost = (status: Record<string, unknown>) => {
    const cost = status.cost
    const shape = record(cost)
      ? Object.entries(cost)
          .map(([k, v]) => `${k.slice(0, 40)}:${typeof v === 'number' ? (v > 0 ? 'positive' : 'zero') : typeof v}`)
          .slice(0, 10)
          .join(',')
      : cost === undefined
        ? 'absent'
        : typeof cost
    if (!costShapes.has(shape) && costShapes.size < 8) {
      costShapes.add(shape)
      diagnostic('status line cost', { cost: shape })
    }
    if (!record(cost) || typeof cost.total_usd !== 'number') return
    conversation?.transcript.cost(cost.total_usd, cost.estimated === true)
  }
  // The model a chat started without --model runs: agy's default, from its
  // /model command at launch or a status line naming it, whichever is first.
  const defaultModel = (id: string, observed: boolean) => {
    if (!session || session.model || session.state !== 'running') return
    session.model = id
    session.effort = agyEffortOf(id)?.level ?? null
    if (observed) observeAntigravityDefaultModel(id)
    sendToClient(session.ws, {
      type: 'session:model-changed',
      sessionId: session.id,
      model: session.model,
      effort: session.effort,
      inPlace: true,
    })
    applyPendingEffort()
    publishUsage()
  }
  // A level picked before agy named its default model: agy switches the
  // variant in place with `/effort` (agy ≥ 1.1.5) between turns; a model
  // without the level keeps its own, and the chat is told so.
  const applyPendingEffort = () => {
    const level = pendingEffort
    if (!level || !session?.model || inTurn) return
    pendingEffort = undefined
    const variant = agyVariant(cachedAntigravityModels() ?? [], session.model, level)
    if (
      variant &&
      variant !== session.model &&
      bridgeWrite(session.id, `\x15/effort ${level}\r`, 'pending-effort', (t) => writeInputToSession(session!, t))
    ) {
      session.model = variant
      session.effort = level
    } else if (!variant) {
      noteTurn(
        'effort',
        'info',
        `Antigravity's model ${session.model} does not offer ${level} effort; it keeps its own.`,
      )
    }
    sendToClient(session.ws, {
      type: 'session:model-changed',
      sessionId: session.id,
      model: session.model,
      effort: session.effort,
      inPlace: true,
    })
  }
  // agy 1.5.20 reports `authenticating` while it loads a valid token at start
  // (seen live: "not signed in … Signing in…", then the prompt) and while it
  // refreshes one later. Only the start is watched: once agy reported any
  // other state, a later `authenticating` is a refresh — or a stale status
  // run arriving late — and a failed refresh shows the sign-in link (`output`).
  let past = false
  let initialPromptObserved = false
  let authTimer: NodeJS.Timeout | undefined
  const authenticating = () => {
    if (refused || past || authTimer) return
    if (antigravityAccount(true).loggedIn === false) return refuseStart('token')
    authTimer = setTimeout(() => refuseStart('start'), signInGraceMs ?? AGY_STARTUP_TIMEOUT_MS)
    authTimer.unref()
  }
  const started = () => {
    initialPromptObserved = true
    past = true
    clearTimeout(authTimer)
    authTimer = undefined
  }
  // agy 1.5.20 connects the MCP servers of .agents/mcp_config.json while a
  // turn is being prepared, and the turn does not wait for them (its
  // non-blocking turn load): the first message of every agy process reached
  // the model without Bridge's tools (live turns 8–11). Its `/mcp` panel loads
  // the same servers into the same manager at once (store.ReloadMcpConfig in
  // its binary), and a later turn finds the gateway loaded ("Server %s already
  // loaded, skipping"). So before the first message reaches agy, Bridge opens
  // the panel at agy's prompt, waits until this agy has listed the gateway's
  // tools, and closes it; no model turn is spent (live probe 01.12: tools/list
  // 0.34 s after `/mcp`, the panel closed by Esc, then typed text reached the prompt).
  // The panel is closed only once it shows the loaded server: an Esc while it
  // still loads only cancels that step, the panel stays and takes the message
  // (live turn 12). The message goes on when agy's prompt footer is back.
  const refusalScreen = new CommandRefusalScreen(
    AGY_NOTHING_TO_COMPACT,
    (id) => {
      nothingToCompact = true
      if (session)
        refuseTerminalCommand(session, 'compact', `Antigravity: ${AGY_NOTHING_TO_COMPACT.toLowerCase()}.`, id)
    },
    AGY_PROMPT_READY,
    (lines) => {
      const mode = antigravityPermissionMode(lines)
      if (session && mode) {
        try {
          observeEngineMode(session, mode)
          nativeModes.get(session)?.observe(mode)
        } catch (error) {
          warnLog('antigravity-mode', String(error))
        }
      }
    },
    (lines, cursor) => antigravityPromptFrame(lines, cursor) && !!antigravityPermissionMode(lines),
  )
  const outputWaiters = new Set<{ text: string; tail: string; seen: (found: boolean) => void }>()
  // Whether agy's prompt takes a line now (its footer), for Bridge's queue.
  // A repaint request is a resize by one column and back: agy redraws its
  // whole screen, its footer last.
  const promptFooter = new PromptFooter({
    grammar: antigravityInputGrammar,
    screen: inputScreen,
    redraw: () => {
      const pty = session?.pty
      if (!pty || session?.state !== 'running') return
      const { cols, rows } = pty
      const temporaryCols = Math.max(2, cols - 1)
      pty.resize(temporaryCols, rows)
      setTimeout(() => {
        if (session?.state === 'running' && pty.cols === temporaryCols && pty.rows === rows) pty.resize(cols, rows)
      }, 60).unref()
    },
  })
  // The next time agy's screen shows `text` (styles stripped: agy colors parts
  // of a line), or false after `ms` or once `signal` aborts.
  const nextOutput = (text: string, ms: number, signal?: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      const waiter = {
        text,
        tail: '',
        seen: (found: boolean) => {
          outputWaiters.delete(waiter)
          clearTimeout(timer)
          signal?.removeEventListener('abort', gone)
          resolve(found)
        },
      }
      const gone = () => waiter.seen(false)
      const timer = setTimeout(gone, ms)
      timer.unref()
      outputWaiters.add(waiter)
      if (signal?.aborted) gone()
      else signal?.addEventListener('abort', gone, { once: true })
    })
  const outputArrived = (data: string) => {
    for (const waiter of [...outputWaiters]) {
      const combined = waiter.tail + data
      if (stripVTControlCharacters(combined).includes(waiter.text)) waiter.seen(true)
      else waiter.tail = combined.slice(-2048)
    }
  }
  // The CLI ended or the chat closed: nothing waits for agy's screen or its
  // gateway any more.
  const cliLife = new AbortController()
  const endWaits = () => {
    for (const waiter of [...outputWaiters]) waiter.seen(false)
  }
  // Settles how the held first message goes on (PreparationOutcome): `drop`
  // when agy's screen is not back at its prompt (the chat is told why, gets its
  // text back, and agy is stopped); `again` after a Ctrl+C before the tools
  // loaded, so the next message is prepared too.
  const loadBridgeTools = async (
    prompt: Promise<boolean>,
    control: PreparationControl,
  ): Promise<PreparationOutcome> => {
    // Teardown or the CLI's exit: Bridge types nothing more into agy.
    const ended = AbortSignal.any([control.ended, cliLife.signal])
    const over = () => ended.aborted || cliExited || refused || !session
    // Ctrl+C stops the waits for the gateway, not the closing of the panel.
    const waiting = AbortSignal.any([ended, control.cancelled])
    const limit = mcpLoadMs ?? AGY_STARTUP_TIMEOUT_MS
    const toolsUnavailable = (detail: Record<string, string>): PreparationOutcome => {
      diagnostic('bridge tools not loaded before the first message', detail)
      refused = true
      const held = control.held()
      if (held.length)
        sendToClient(session!.ws, {
          type: 'session:output',
          sessionId: session!.id,
          data: `\r\n${AGY_NOT_SENT}\r\n${held.join('\r\n\r\n').replace(/\r?\n/g, '\r\n')}\r\n`,
        })
      sendToClient(session!.ws, { type: 'session:error', sessionId: session!.id, error: ANTIGRAVITY_TOOLS_UNAVAILABLE })
      stopCli()
      return 'drop'
    }
    const seen = await Promise.race([prompt, abortedAs(waiting, false)])
    if (over()) return 'drop'
    // Nothing typed yet, so the screen is agy's own.
    if (control.cancelled.aborted) return 'again'
    if (!seen) {
      return toolsUnavailable({ prompt: 'not seen' })
    }
    const listed = whenMcpToolsListed(session!, limit, waiting)
    const shown = nextOutput(AGY_MCP_LOADED, limit, waiting)
    // Ctrl+U first: keys typed after an earlier Ctrl+C may sit at the prompt.
    bridgeWrite(session!.id, '\x15/mcp\r', 'mcp-check', (t) => {
      session!.pty.write(t)
      return true
    })
    // Both resolve false once Ctrl+C stops the waits.
    const loaded = (await listed) && (await shown)
    let back = false
    for (let attempt = 0; attempt < 3 && !back; attempt++) {
      // Checked before the waiter exists: no wait outlives the session.
      if (over()) return 'drop'
      const footer = nextOutput(AGY_PROMPT_READY, mcpLoadMs ?? AGY_PANEL_CLOSE_MS, ended)
      session!.pty.write('\x1b')
      back = await footer
    }
    if (over()) return 'drop'
    if (!back) {
      // agy's panel is still open: Enter there opens a server action ([Restart],
      // live turn 12), so the message is not typed into it.
      refused = true
      diagnostic('agy panel did not close; first message not sent', { listed: String(loaded) })
      warnLog('Antigravity did not return to its prompt after /mcp', { sessionId: session!.id })
      const held = control.held()
      if (held.length)
        sendToClient(session!.ws, {
          type: 'session:output',
          sessionId: session!.id,
          data: `\r\n${AGY_NOT_SENT}\r\n${held.join('\r\n\r\n').replace(/\r?\n/g, '\r\n')}\r\n`,
        })
      sendToClient(session!.ws, { type: 'session:error', sessionId: session!.id, error: ANTIGRAVITY_PANEL_STUCK })
      stopCli()
      return 'drop'
    }
    if (control.cancelled.aborted && !loaded) return 'again'
    if (!loaded) return toolsUnavailable({ listed: 'false' })
    return 'done'
  }
  let timer: NodeJS.Timeout | undefined
  let disposeSurvey: (() => void) | undefined
  const stop = () => {
    cliExited = true
    releaseSchemaFolder(schemaRoot, launch.sessionId)
    if (timer) clearInterval(timer)
    disposeSurvey?.()
    disposeSurvey = undefined
    clearTimeout(authTimer)
    endWaits()
    refusalScreen.dispose()
    promptFooter.dispose()
    rewind.dispose()
    resume.dispose()
    cliLife.abort()
    drain()
    if (session) {
      session.nativeHooks = undefined
      nativeModes.delete(session)
    }
  }
  try {
    signal?.throwIfAborted()
    // Сессионный MCP-шлюз — документированный файл workspace (cwd agy = каталог сессии).
    // Контекст сессии (реальный путь пользователя, шлюз, синхронизированные
    // правила) — тот же текст, что у остальных движков; agy читает GEMINI.md
    // рабочего каталога (встроенная документация правил CLI).
    assertAntigravitySnapshot(config)
    fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
    // Before GEMINI.md and its generation: see syncedInstructionsBaseline.
    const syncedBaseline = syncedInstructionsBaseline(config.bearerHash, config.cwd || '')
    writeLaunchInstructions(settingsDir, config)
    if (config.bearerHash)
      await withSyncSnapshotLock(config.bearerHash, () =>
        refreshAntigravityUserConfiguration({
          id: launch.sessionId,
          mcpEndpoint,
          settingsDir,
          bearerHash: config.bearerHash,
          cwd: config.cwd || '',
          launchConfig: config,
        } as PtySession),
      )
    const workspace = path.join(settingsDir, '.agents')
    fs.mkdirSync(workspace, { recursive: true, mode: 0o700 })
    // agy declares up front only the tools mcp_config.json marks eager
    // (McpServer.tools: name → {eager, background}) and drops the largest of
    // them when they exceed its customization budget: the client's built-in
    // tools are always marked, the others within a bounded share and the rest
    // stay on demand (antigravity-eager-tools.ts).
    const loading = antigravityToolLoading({
      registeredTools: config.carryRegistrations?.registeredTools ?? [],
      host: config.host,
      engine: 'antigravity',
    })
    diagnostic('gateway tool loading', { eager: loading.eager.join(','), onDemand: loading.onDemand.join(',') })
    const eager = loading.eager.map((name) => [name, { eager: true }])
    fs.writeFileSync(
      path.join(workspace, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          [AGY_MCP_SERVER]: {
            serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${mcpEndpoint.id}`,
            headers: { Authorization: `Bearer ${mcpEndpoint.token}` },
            tools: Object.fromEntries(eager),
            // agy ends a tool call after 180 s unless the server sets its own
            // limit (mcp_config.json `timeoutSeconds`, documented in agy 1.1.16;
            // 0 means the default): Claude chats' limit instead.
            timeoutSeconds: MCP_TOOL_TIMEOUT_MS / 1000,
          },
        },
      }),
      { mode: 0o600 },
    )
    // Bridge's settings for this agy only, its session directory trusted in them.
    const sessionSettings = writeAntigravitySessionSettings(settingsDir)
    const cli = antigravityProcess()
    // The model list for the effort selector and the status line model, read
    // while agy starts instead of at the first change (10-minute cache).
    void loadAntigravityModels().catch(() => {})
    const env = cli.env
    env[HOOK_RELAY_TOKEN_ENV] = mcpToken
    env[AGY_HOOK_BASE_ENV] = `http://127.0.0.1:${serverConfig.port}/api/hooks/${encodeURIComponent(launch.sessionId)}`
    // Bridge's compaction policy (auto-compact.ts): agy compacts at the same
    // token count as Claude chats. agy 1.5.20 takes a token count here and
    // shows it in /context and /model ("Auto-compact at N tokens (overridden
    // by AGY_CLI_AUTO_COMPACT_OVERRIDE=N)"); unset, its server default applies.
    // A resumed chat runs its own model (a wake, a server restart, a
    // reconnect: the client's resume names none), by the rule Claude chats
    // follow: the model last picked in it, or the one that answered after
    // that pick. Its id names the effort variant, so the level comes back too.
    if (!config.model && config.resumeConversationId)
      config.model =
        modelForResumeWithSelection(
          config.resumeConversationId,
          lastModelEntryFromJsonlTail(
            nativeTranscriptPath({ settingsDir, nativeId: config.resumeConversationId })!,
            'antigravity',
          ),
        ) ?? undefined
    compactAt = autoCompactThreshold(agyModelWindows.get(config.model ?? '') ?? null)
    env[AGY_AUTO_COMPACT_ENV] = String(compactAt)
    // A named model carries its level in the id, and `--effort` would conflict
    // with it. agy's own default model is read while agy starts (defaultModel),
    // and agy refuses to start with `--effort` for a model without effort
    // variants: a level picked for it waits for the model.
    if (config.model) config.effort = agyEffortOf(config.model)?.level || undefined
    else if (!(AGY_EFFORTS as readonly (string | undefined)[]).includes(config.effort)) config.effort = undefined
    pendingEffort = config.model ? undefined : config.effort
    // A resumed conversation runs the permission mode last picked in it.
    if (!config.permissionMode && config.resumeConversationId) {
      config.permissionMode = restoredEngineMode(
        launch.tokenId,
        config.resumeConversationId,
        settingsDir,
        host.followCompactLinks,
        AGY_PERMISSION_MODES,
      )
    }
    if (config.permissionMode && !Object.hasOwn(AGY_MODE_FLAGS, config.permissionMode))
      throw new Error(`Unsupported Antigravity permission mode: ${config.permissionMode.slice(0, 32)}`)
    const modeFlags = AGY_MODE_FLAGS[config.permissionMode ?? 'default'] ?? []
    // The session's own flags (SessionConfig.extraArgs) go last, as Claude's; a
    // mode of their own would contradict the chat's pick.
    const extra = config.extraArgs ?? []
    if (config.permissionMode && extra.some((arg) => /^--(mode|dangerously-skip-permissions)(=|$)/.test(arg)))
      throw new Error('Conflicting launch flags for the selected Antigravity permission mode.')
    const args: string[] = ['--settings', sessionSettings, ...modeFlags]
    if (config.model) args.push('--model', config.model)
    if (config.resumeConversationId) {
      // Every CLI start on an existing conversation (resume, wake, restart):
      // repair earlier imports before agy reads them, not only on new delivery.
      repairAntigravityJournal(config.resumeConversationId)
      args.push('--conversation', config.resumeConversationId)
    }
    // This process's log is the provenance of a zero-history rewind's new root.
    // Shared-home logs cannot establish which Bridge session owns that root.
    if (extra.some((arg) => /^--log-file(?:=|$)/.test(arg)))
      throw new Error('The session owns its Antigravity log file.')
    fs.writeFileSync(cliDebugLogPath(settingsDir), '', { mode: 0o600 })
    args.push('--log-file', cliDebugLogPath(settingsDir))
    args.push(...extra)
    // Before agy connects and writes its schemas; released when it exits (stop).
    holdSchemaFolder(schemaRoot, launch.sessionId)
    const pty = await spawnInteractivePty(launch, cli.command, [...cli.prefix, ...args], env)
    const write = pty.write.bind(pty)
    pty.write = (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      write(data)
      identity.input(text)
    }
    // agy's shared caches are edited only while no agy runs (antigravity-forget.ts).
    pty.onExit(agyProcessStarted())
    pty.onExit(stop)
    session = {
      ...interactiveSession(launch, pty, mcpToken, mcpEndpoint),
      nativeHooks: (event, payload) =>
        withAntigravityUserHooks(session!, event, payload, (effective) => nativeHooks(event, effective)),
      permissionModes: AGY_PERMISSION_MODES,
    }
    recordInitialSyncedInstructions(session, syncedBaseline)
    nativeModes.set(session, new NativeModeControl((key) => pty.write(key), cliLife.signal))
    // agy's hooks and status line say when a turn runs and its footer when its
    // prompt takes a line: Bridge queues every message with receipts and types
    // each only at that prompt (terminal-delivery.ts).
    control = new SessionCliControl(session, undefined, undefined, {
      holdQueue: true,
      inputScreen,
      steering: {
        key: '\x1bm',
        wait: () => promptFooter.wait(0, true),
      },
      programStatusApp: 'antigravity',

      promptWait: (since) => {
        const why = promptFooter.wait(since)
        return why && `Waiting for Antigravity: ${why}.`
      },
    })
    let dismissedSurveyPanel = 0
    disposeSurvey = inputScreen.subscribe((facts) => {
      if (cliExited || session?.state !== 'running' || !facts.complete || facts.kind !== 'panel') return
      if (facts.panel === dismissedSurveyPanel) return
      const key = antigravitySurveyDismissKey(inputScreen.lines)
      if (!key) return
      dismissedSurveyPanel = facts.panel
      write(key)
    })
    driverNavigation(session, (source) =>
      ['rewind', 'resume', 'clear'].includes(source) && (rewind.occupied || resume.occupied)
        ? 'Busy: the previous rewind or resume has not finished yet.'
        : source === 'compact' && nothingToCompact
          ? `Antigravity: ${AGY_NOTHING_TO_COMPACT.toLowerCase()}.`
          : undefined,
    )
    driverSettles(session, (command) => {
      // Another conversation (resume, rewind, clear) may have something to compact.
      if (command.source !== 'compact') nothingToCompact = false
      if (command.source === 'compact') refusalScreen.delivered(command.id)
      if (command.source === 'rewind')
        rewind.delivered(command.id, conversation?.nativeId ?? '', undefined, command.inputBoundary)
      if (command.source === 'resume') {
        resume.delivered(command.id, conversation?.nativeId ?? '', command.target, command.inputBoundary)
      }
    })
    session.arrowsNavigate = () => promptFooter.arrowsNavigate()
    control.parser.report = questionBeforePrompt
    host.register(session)
    registered = true
    // A chat that names its model at launch shows its limits at once.
    if (session.model) publishUsage()
    // The quota is the shared account's: a read made for another chat or the
    // engine card is this chat's news too, or an idle chat keeps an old figure.
    onAntigravityUsage(() => publishUsage(), cliLife.signal)
    if (!committed)
      session.attachTranscript = () => {
        committed = true
        session!.attachTranscript = undefined
        watch()
      }
    // Запрос входа: ссылку не извлекаем и не передаём. Признак — домен Google
    // в выводе. Слушатель стоит ДО пересылки вывода клиенту: на признаке
    // пересылка закрывается раньше, чем этот фрагмент консоли уйдёт в чат.
    // agy 1.5.20 sends no Stop after Ctrl+C (live 02.12): the Stop Bridge sent
    // ends the turn at agy's next idle state (Status hook).
    session.onUserInterrupt = () => {
      if (inTurn) interruptSent = true
    }
    ;(session as PtySession & { onCustomTitle?: (t: string) => void }).onCustomTitle = (title) => {
      conversation?.transcript.customTitle(title)
    }
    let authTail = ''
    const prompt = nextOutput(AGY_PROMPT_READY, AGY_STARTUP_TIMEOUT_MS)
    pty.onData((data) => {
      promptFooter.resize(pty.cols, pty.rows)
      promptFooter.output(data)
      outputArrived(data)
      refusalScreen.resize(pty.cols, pty.rows)
      refusalScreen.output(data)
      rewind.resize(pty.cols, pty.rows)
      rewind.output(data)
      resume.resize(pty.cols, pty.rows)
      resume.output(data)
      authTail = (authTail + data).slice(-8192)
      if (/https:\/\/(?:accounts\.google\.com|antigravity\.google)\//.test(authTail)) {
        authTail = ''
        refuseStart('output')
      }
    })
    prepareAtFirstPrompt(session, (control) => loadBridgeTools(prompt, control))
    attachOutputDebounce(session)
    wireInteractiveLifecycle(launch, session)
    if (config.resumeConversationId) adopt({ conversationId: config.resumeConversationId })
    // Readiness uses the native model/effort catalog even for an explicit model.
    if (!config.model)
      // The model list first: an effort level waiting for the model needs its variants.
      void Promise.all([loadAntigravityDefaultModel(), loadAntigravityModels().catch(() => null)])
        .then(([id]) => defaultModel(id, false))
        .catch(() => diagnostic('default model unavailable'))
    const modelReadiness = new AntigravityModelReadiness()
    timer = setInterval(() => {
      modelReadiness.poll(() => {
        if (cliExited) return
        promptFooter.refresh()
        rewind.refresh()
        resume.refresh()
      })
      try {
        drain(true)
        // Bootstrap once when the CLI reaches its first editable prompt
        // without publishing an idle Status hook.
        if (!initialPromptObserved && promptFooter.ready(0)) {
          initialPromptObserved = true
          started()
          control?.nativeStatus('idle')
        }
        const fork = rewindLog.poll()
        if (fork) {
          if (fork.requestId === clearedRewind) {
            adopt({ conversationId: fork.to })
            rewindLog.cancel(fork.requestId)
            clearedRewind = undefined
          } else rewind.confirm(fork)
        }
        if (rewindLog.rootExited) rewind.rootExited()
        const resumed = resumeLog.poll()
        if (resumed) resume.confirm(resumed)
      } catch {
        diagnostic('rewind provenance unavailable')
      }
      // Deadlines must run even after an I/O error or a torn trailing record.
      let drained = false
      let checkpoint = 'unavailable'
      try {
        drained = rewindLog.caughtUp && resumeLog.caughtUp && (!conversation || conversation.transcript.caughtUp)
        checkpoint = `${rewindLog.checkpoint}:${resumeLog.checkpoint}:${conversation?.nativeId}:${conversation?.transcript.checkpoint}`
      } catch {
        diagnostic('navigation checkpoint unavailable')
      }
      try {
        rewind.poll(checkpoint, Date.now(), drained)
        resume.poll(checkpoint, Date.now(), drained)
      } catch {
        diagnostic('navigation publication unavailable; retrying')
      }
    }, 100)
    timer.unref()
    return session
  } catch (error) {
    stop()
    if (session) session.pty.kill()
    throw error
  }
}
