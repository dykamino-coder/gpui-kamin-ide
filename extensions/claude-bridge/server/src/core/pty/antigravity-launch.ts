// Интерактивный agy: https://antigravity.google/docs/cli-reference
// Живой поток и история пока из хвоста журнала: транспорт модели/CA не установлены.
// Дом CLI общий на сервер (antigravity-home.ts); сессионное — в каталоге сессии.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { config as serverConfig } from '../config'
import { nativeTranscriptPath } from '../conversation/conversation'
import { warnLog } from '../logging'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/proxy-rewriter'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { sessionOffersTool } from './mcp-session-catalog'
import { attachOutputDebounce, sendToClient } from './session-io'
import { agyEffortOf, changeAntigravitySettings } from './antigravity-models'
import { antigravityProcess } from './antigravity-catalog'
import { readModelSelection } from './model-selection'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { SessionCliControl } from './session-cli-control'
import { spawnInteractivePty, interactiveSession, wireInteractiveLifecycle } from './pty-launch'
import { AntigravityTranscript } from './antigravity-transcript'
import { bridgeToolName } from './antigravity-steps'
import {
  AGY_HOOK_BASE_ENV,
  ANTIGRAVITY_SIGN_IN_REQUIRED,
  antigravityAccount,
  observeAntigravitySignIn,
  prepareAntigravityHome,
} from './antigravity-home'
import { AGY_STARTUP_TIMEOUT_MS } from '../engine/engines'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import { sessionInstructions } from './session-instructions'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from './types'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
/** The Bridge gateway's name in mcp_config.json; agy names its tools after it. */
const AGY_MCP_SERVER = 'bridge'
const pointer = (dir: string, id: string) => path.join(dir, `.bridge-agy-transcript-${id}.json`)

// app_data_dir CLI: ~/.gemini/antigravity-cli в общем доме; точный путь приходит из хука.
// Читается только журнал внутри этого каталога, с документированным суффиксом.
function checkedTranscript(appDir: string, id: string, input: unknown): string {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Invalid native transcript path')
  const resolved = path.resolve(input)
  const relative = path.relative(appDir, resolved)
  const suffix = path.join('brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative !== suffix)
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

export const antigravityDriver: EngineDriver = {
  id: 'antigravity',
  resume: 'native',
  liveSource: 'transcript',
  // agy's effort is the variant named by its model id (antigravity-models.ts):
  // the model picked for agy carries it, another engine's level does not.
  switchEffort: () => undefined,
  changeSettings: changeAntigravitySettings,
  // SessionStart names the conversation before agy writes its transcript: an
  // empty chat has nothing to resume yet.
  hasNativeConversation(dir, id) {
    const { appDir } = prepareAntigravityHome()
    const input = validId(id) ? savedTranscript(appDir, dir, id) : undefined
    return !!input && fs.existsSync(input)
  },
  async prepareSegmentResume(segment) {
    const { appDir } = prepareAntigravityHome()
    const input =
      segment.nativeId && validId(segment.nativeId)
        ? savedTranscript(appDir, segment.settingsDir, segment.nativeId)
        : undefined
    return !!input && fs.existsSync(input)
  },
  async prepareNativeResume(dir, id) {
    const { appDir } = prepareAntigravityHome()
    const input = validId(id) ? savedTranscript(appDir, dir, id) : undefined
    if (!input || !fs.existsSync(input)) throw new Error('Antigravity native transcript is unavailable')
  },
  launch: launchAntigravity,
}

async function launchAntigravity(launch: EngineLaunch): Promise<PtySession> {
  const { config, settingsDir, host, signal } = launch
  await waitForDevCliStartup(devCli(), signal)
  const { appDir } = prepareAntigravityHome()
  const mcpEndpoint = await mcpIdentity(launch.tokenId, settingsDir)
  // Обычный сессионный токен Bridge (как у Claude): общий маршрут хуков и MCP.
  const mcpToken = randomUUID()
  let session: PtySession | undefined
  let control: SessionCliControl | undefined
  let transcript: AntigravityTranscript | undefined
  let nativeId: string | undefined
  let inTurn = false
  let committed = !config.deferTranscript
  let watching = false
  let failed = false
  const diagnostic = (reason: string, detail: Record<string, string> = {}) => {
    // Только категория, без текста пользователя, аргументов инструментов и URL входа.
    fs.appendFileSync(
      path.join(settingsDir, 'antigravity-diagnostic.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), reason, ...detail })}\n`,
      { mode: 0o600 },
    )
  }
  const drain = () => {
    if (failed) return
    try {
      transcript?.drain()
    } catch {
      failed = true
      diagnostic('transcript projection stopped; native file retained')
      warnLog('Antigravity transcript projection stopped', { sessionId: launch.sessionId })
      if (session)
        sendToClient(session.ws, {
          type: 'session:error',
          sessionId: session.id,
          error: 'Antigravity transcript projection stopped; inspect the native console.',
        })
    }
  }
  const watch = () => {
    if (!committed || watching || !session || !transcript) return
    watching = true
    attachSessionJsonlWatcher(session, { ...config, deferTranscript: false }, 0, {
      engine: 'antigravity',
      fixedTranscript: transcript.output,
      recordCompactLink: host.recordCompactLink,
    })
  }
  const adopt = (payload: Record<string, unknown>) => {
    const id = payload.conversationId ?? payload.conversation_id
    if (!id) return
    if (!validId(id)) throw new Error('Invalid native id')
    if (nativeId && nativeId !== id) throw new Error('Unexpected native conversation change')
    const supplied = payload.transcriptPath ?? payload.transcript_path
    const input = supplied ? checkedTranscript(appDir, id, supplied) : savedTranscript(appDir, settingsDir, id)
    if (!input) return
    if (transcript) {
      if (input !== transcript.input) throw new Error('Unexpected native transcript path change')
      return
    }
    nativeId = id
    fs.writeFileSync(pointer(settingsDir, id), JSON.stringify({ path: input }), { mode: 0o600 })
    transcript = new AntigravityTranscript(input, nativeTranscriptPath({ settingsDir, nativeId: id })!, id, diagnostic)
    if (!session) throw new Error('Session not registered')
    session.cliConversationId = id
    watch()
    drain()
  }
  // Заметка хода в истории чата (тот же вид system-записи, что у ChatGPT);
  // без журнала — сообщением сессии, чтобы ошибка не терялась.
  const noteTurn = (kind: string, level: 'info' | 'error', text: string, interrupted = false) => {
    try {
      if (transcript && !failed) {
        transcript.note(kind, level, text, interrupted)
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
    noteTurn('error', 'error', message)
    if (!session) return
    void recordApiError({
      sessionId: nativeId ?? null,
      userName: session.userName,
      engine: 'antigravity',
      errorType: providerErrorType(message),
      raw: `Stop ERROR: ${message}`,
    })
  }
  // Адаптер событий agy для общего маршрута хуков Bridge (hooks/routes.ts).
  // Ответ — stdout хука; undefined — ничего (не блокирует Stop и прочие).
  const nativeHooks = (event: string, payload: Record<string, unknown>): object | undefined => {
    if (!session) throw new Error('Session not registered')
    try {
      adopt(payload)
    } catch {
      diagnostic('invalid hook or status payload')
      if (event === 'PreToolUse') return { decision: 'deny', reason: 'Bridge rejected hook payload' }
      return undefined
    }
    switch (event) {
      case 'PreToolUse': {
        // Только шлюз Bridge. Окончательное разрешение/отказ принимает клиент
        // существующим mcp:call → mcp:response/mcp:denied, без второго диалога.
        // Тот же каталог, что отдаёт tools/list шлюза: встроенные, серверные и внешние.
        const tool = bridgeToolName(payload.toolCall, AGY_MCP_SERVER)
        const allowed = tool !== undefined && sessionOffersTool(session, tool)
        return {
          decision: allowed ? 'auto_approve' : 'deny',
          reason: allowed ? 'Bridge client permission gateway' : 'Only Bridge MCP gateway tools are permitted',
        }
      }
      case 'PreInvocation':
        // The first model call of a turn: its error and interruption are not shown yet.
        if (!inTurn) {
          drain()
          if (!failed) transcript?.turnStarted()
        }
        inTurn = true
        control?.nativeStatus('working')
        return undefined
      case 'Stop': {
        drain()
        // docs/hooks: terminationReason ERROR (с полем error) и USER_CANCELED
        // завершают ход независимо от fullyIdle; остальные — по fullyIdle.
        const reason = payload.terminationReason
        if (reason === 'ERROR') turnFailed(payload.error)
        else if (reason === 'USER_CANCELED') noteTurn('canceled', 'info', 'Interrupted by user', true)
        if (payload.fullyIdle === true || reason === 'ERROR' || reason === 'USER_CANCELED') {
          inTurn = false
          control?.nativeStatus(reason === 'ERROR' ? 'error' : 'done')
          // Завершённый ход — доказательство входа общего аккаунта.
          if (reason !== 'ERROR' && reason !== 'USER_CANCELED') observeAntigravitySignIn(true)
        }
        return undefined
      }
      case 'Status': {
        const state = payload.agent_state
        if (state === 'authenticating') authenticating()
        else if (typeof state === 'string' && state) started()
        if (state === 'error') control?.nativeStatus('error')
        else if (!inTurn && state === 'idle') control?.nativeStatus('idle')
        else if (state === 'working' || state === 'tool_use' || state === 'reviewing') control?.nativeStatus('working')
        drain()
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
    })
    session.pty.kill()
  }
  // agy 1.5.20 reports `authenticating` while it loads a valid token at start
  // (seen live: "not signed in … Signing in…", then the prompt) and while it
  // refreshes one later. Only the start is watched: once agy reported any
  // other state, a later `authenticating` is a refresh — or a stale status
  // run arriving late — and a failed refresh shows the sign-in link (`output`).
  let past = false
  let authTimer: NodeJS.Timeout | undefined
  const authenticating = () => {
    if (refused || past || authTimer) return
    if (antigravityAccount(true).loggedIn === false) return refuseStart('token')
    authTimer = setTimeout(() => refuseStart('start'), signInGraceMs ?? AGY_STARTUP_TIMEOUT_MS)
    authTimer.unref()
  }
  const started = () => {
    past = true
    clearTimeout(authTimer)
    authTimer = undefined
  }
  let timer: NodeJS.Timeout | undefined
  const stop = () => {
    if (timer) clearInterval(timer)
    clearTimeout(authTimer)
    drain()
    if (session) session.nativeHooks = undefined
  }
  try {
    signal?.throwIfAborted()
    // Сессионный MCP-шлюз — документированный файл workspace (cwd agy = каталог сессии).
    // Контекст сессии (реальный путь пользователя, шлюз, синхронизированные
    // правила) — тот же текст, что у остальных движков; agy читает GEMINI.md
    // рабочего каталога (встроенная документация правил CLI).
    fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(settingsDir, 'GEMINI.md'), sessionInstructions(config, 'antigravity'), { mode: 0o600 })
    const workspace = path.join(settingsDir, '.agents')
    fs.mkdirSync(workspace, { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      path.join(workspace, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          [AGY_MCP_SERVER]: {
            serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${mcpEndpoint.id}`,
            headers: { Authorization: `Bearer ${mcpEndpoint.token}` },
          },
        },
      }),
      { mode: 0o600 },
    )
    const cli = antigravityProcess()
    const env = cli.env
    env[HOOK_RELAY_TOKEN_ENV] = mcpToken
    env[AGY_HOOK_BASE_ENV] = `http://127.0.0.1:${serverConfig.port}/api/hooks/${encodeURIComponent(launch.sessionId)}`
    // A resumed chat runs the model last picked in it (a wake, a server
    // restart); its id names the effort variant, so the level comes back too.
    if (!config.model && config.resumeConversationId)
      config.model = readModelSelection(config.resumeConversationId)?.model ?? undefined
    // Only `--model`: `--effort` would conflict with the variant in the id.
    config.effort = (config.model && agyEffortOf(config.model)?.level) || undefined
    const args: string[] = []
    if (config.model) args.push('--model', config.model)
    if (config.resumeConversationId) args.push('--conversation', config.resumeConversationId)
    const pty = await spawnInteractivePty(launch, cli.command, [...cli.prefix, ...args], env)
    pty.onExit(stop)
    session = { ...interactiveSession(launch, pty, mcpToken, mcpEndpoint), nativeHooks }
    control = new SessionCliControl(session)
    host.register(session)
    if (!committed)
      session.attachTranscript = () => {
        committed = true
        session!.attachTranscript = undefined
        watch()
      }
    // Запрос входа: ссылку не извлекаем и не передаём. Признак — домен Google
    // в выводе. Слушатель стоит ДО пересылки вывода клиенту: на признаке
    // пересылка закрывается раньше, чем этот фрагмент консоли уйдёт в чат.
    let authTail = ''
    pty.onData((data) => {
      authTail = (authTail + data).slice(-8192)
      if (/https:\/\/(?:accounts\.google\.com|antigravity\.google)\//.test(authTail)) {
        authTail = ''
        refuseStart('output')
      }
    })
    attachOutputDebounce(session)
    wireInteractiveLifecycle(launch, session)
    if (config.resumeConversationId) adopt({ conversationId: config.resumeConversationId })
    timer = setInterval(drain, 100)
    timer.unref()
    return session
  } catch (error) {
    stop()
    if (session) session.pty.kill()
    throw error
  }
}
