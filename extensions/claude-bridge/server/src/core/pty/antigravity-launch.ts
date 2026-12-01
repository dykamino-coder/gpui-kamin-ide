// Интерактивный agy: https://antigravity.google/docs/cli-reference
// Живой поток и история пока из хвоста журнала: транспорт модели/CA не установлены.
// Дом CLI общий на сервер (antigravity-home.ts); сессионное — в каталоге сессии.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { config as serverConfig } from '../config'
import { nativeTranscriptPath } from '../conversation/conversation'
import { warnLog } from '../logging'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/proxy-rewriter'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { buildInteractiveEnv } from './session-env'
import { attachOutputDebounce, sendToClient } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { SessionCliControl } from './session-cli-control'
import { spawnInteractivePty, interactiveSession, wireInteractiveLifecycle } from './pty-launch'
import { AntigravityTranscript } from './antigravity-transcript'
import {
  AGY_HOOK_BASE_ENV,
  ANTIGRAVITY_SIGN_IN_REQUIRED,
  observeAntigravitySignIn,
  prepareAntigravityHome,
} from './antigravity-home'
import { engineDescriptor } from '../engine/engines'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import { sessionInstructions } from './session-instructions'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from './types'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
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

/** `agy --effort` levels (docs/cli/reference). */
const AGY_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

export const antigravityDriver: EngineDriver = {
  id: 'antigravity',
  resume: 'native',
  liveSource: 'transcript',
  // agy takes `--effort` at launch (docs/cli/reference); another engine's
  // level it does not know starts agy on its own default.
  switchEffort: (effort) => (AGY_EFFORTS.has(effort) ? effort : undefined),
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
  const developmentCli = devCli()
  await waitForDevCliStartup(developmentCli, signal)
  const { home, appDir } = prepareAntigravityHome()
  const toolPrefix = engineDescriptor('antigravity').mcpToolPrefix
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
  const diagnostic = (reason: string) => {
    // Только категория, без текста пользователя, аргументов инструментов и URL входа.
    fs.appendFileSync(
      path.join(settingsDir, 'antigravity-diagnostic.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), reason })}\n`,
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
        const call = payload.toolCall
        const name = record(call) ? call.name : undefined
        // Только шлюз Bridge. Окончательное разрешение/отказ принимает клиент
        // существующим mcp:call → mcp:response/mcp:denied, без второго диалога.
        const allowed =
          typeof name === 'string' && session.registeredTools.some((tool) => `${toolPrefix}${tool.name}` === name)
        return {
          decision: allowed ? 'auto_approve' : 'deny',
          reason: allowed ? 'Bridge client permission gateway' : 'Only registered Bridge MCP tools are permitted',
        }
      }
      case 'PreInvocation':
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
        if (state === 'authenticating') signInRequired()
        else if (state === 'error') control?.nativeStatus('error')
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
  const signInRequired = () => {
    if (refused || !session) return
    refused = true
    // Неотправленный вывод консоли (с запросом входа) отбрасывается.
    session.outputDebounce?.dispose()
    observeAntigravitySignIn(false)
    control?.nativeStatus('blocked')
    sendToClient(session.ws, { type: 'session:error', sessionId: session.id, error: ANTIGRAVITY_SIGN_IN_REQUIRED })
    session.pty.kill()
  }
  let timer: NodeJS.Timeout | undefined
  const stop = () => {
    if (timer) clearInterval(timer)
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
          bridge: {
            serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${mcpEndpoint.id}`,
            headers: { Authorization: `Bearer ${mcpEndpoint.token}` },
          },
        },
      }),
      { mode: 0o600 },
    )
    const env = { ...buildInteractiveEnv(), ...engineDescriptor('antigravity').cli.env }
    // Общий дом сервера: вход один раз на сервер. Поддержку HOME и
    // ANTIGRAVITY_APP_DATA_DIR (имя из бинарника) реальным agy проверит владелец.
    env.HOME = home
    env.USERPROFILE = home
    env.ANTIGRAVITY_APP_DATA_DIR = appDir
    // agy — Go, а не Node: доверенный CA Bridge передаём и под его именем
    // (AGY_CA_CERT из бинарника), как CODEX_CA_CERTIFICATE у Codex.
    if (env.NODE_EXTRA_CA_CERTS && !env.AGY_CA_CERT) env.AGY_CA_CERT = env.NODE_EXTRA_CA_CERTS
    env[HOOK_RELAY_TOKEN_ENV] = mcpToken
    env[AGY_HOOK_BASE_ENV] = `http://127.0.0.1:${serverConfig.port}/api/hooks/${encodeURIComponent(launch.sessionId)}`
    const args: string[] = []
    // Model and effort are launch flags: without a live switch on the session
    // (types/pty.ts liveSwitch), a change restarts agy with --conversation.
    if (config.model) args.push('--model', config.model)
    if (config.effort && AGY_EFFORTS.has(config.effort)) args.push('--effort', config.effort)
    if (config.resumeConversationId) args.push('--conversation', config.resumeConversationId)
    const fixture = fileURLToPath(new URL('../../../test-support/fake-antigravity.mjs', import.meta.url))
    if (developmentCli && !fs.existsSync(fixture)) throw new Error('Antigravity fake CLI unavailable')
    const pty = await spawnInteractivePty(
      launch,
      developmentCli?.command ?? (process.platform === 'win32' ? 'agy.cmd' : 'agy'),
      [...(developmentCli ? [fixture] : []), ...args],
      env,
    )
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
        signInRequired()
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
