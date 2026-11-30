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
import { AGY_HOOK_BASE_ENV, prepareAntigravityHome } from './antigravity-home'
import { engineDescriptor } from '../engine/engines'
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

function savedTranscript(dir: string, id: string): string | undefined {
  try {
    const { appDir } = prepareAntigravityHome()
    return checkedTranscript(appDir, id, JSON.parse(fs.readFileSync(pointer(dir, id), 'utf8')).path)
  } catch {
    return undefined
  }
}

export const antigravityDriver: EngineDriver = {
  id: 'antigravity',
  resume: 'native',
  liveSource: 'transcript',
  switchEffort: () => undefined,
  async prepareSegmentResume(segment) {
    const input =
      segment.nativeId && validId(segment.nativeId) ? savedTranscript(segment.settingsDir, segment.nativeId) : undefined
    return !!input && fs.existsSync(input)
  },
  async prepareNativeResume(dir, id) {
    const input = validId(id) ? savedTranscript(dir, id) : undefined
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
    const input = supplied ? checkedTranscript(appDir, id, supplied) : savedTranscript(settingsDir, id)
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
      case 'Stop':
        drain()
        if (payload.fullyIdle === true) {
          inTurn = false
          control?.nativeStatus('done')
        }
        return undefined
      case 'Status': {
        const state = payload.agent_state
        if (state === 'authenticating') {
          control?.nativeStatus('blocked')
          sendToClient(session.ws, {
            type: 'session:engine-auth',
            sessionId: session.id,
            engine: 'antigravity',
            required: true,
          })
        } else if (state === 'error') control?.nativeStatus('error')
        else if (!inTurn && state === 'idle') control?.nativeStatus('idle')
        else if (state === 'working' || state === 'tool_use' || state === 'reviewing') control?.nativeStatus('working')
        drain()
        return undefined
      }
      default:
        return undefined
    }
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
    if (config.model) args.push('--model', config.model)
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
    attachOutputDebounce(session)
    wireInteractiveLifecycle(launch, session)
    // Ссылку передаём наверх, вход и пересылка кода — следующее изменение.
    // Только домен Google; фрагменты вывода/URL не пишутся в диагностику.
    let authTail = ''
    pty.onData((data) => {
      authTail = (authTail + data).slice(-8192)
      const match = authTail.match(/https:\/\/(?:accounts\.google\.com|antigravity\.google)\/[^\s\x1b<>"']+/)
      if (match && /[\s\r\n]/.test(authTail.slice(match.index! + match[0].length))) {
        sendToClient(session!.ws, {
          type: 'session:engine-auth',
          sessionId: session!.id,
          engine: 'antigravity',
          required: true,
          url: match[0],
        })
        control?.nativeStatus('blocked')
        authTail = ''
      }
    })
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
