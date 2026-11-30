// Интерактивный agy: https://antigravity.google/docs/cli-reference
// Живой поток и история пока из хвоста журнала: транспорт модели/CA не установлены.
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { config as serverConfig } from '../config'
import { nativeTranscriptPath } from '../conversation/conversation'
import { warnLog } from '../logging'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { buildInteractiveEnv } from './session-env'
import { attachOutputDebounce, sendToClient } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { SessionCliControl } from './session-cli-control'
import { spawnInteractivePty, interactiveSession, wireInteractiveLifecycle } from './pty-launch'
import { AntigravityTranscript } from './antigravity-transcript'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import type { PtySession } from './types'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
const homeOf = (dir: string) => path.join(dir, '.bridge-antigravity-home')
const pointer = (dir: string, id: string) => path.join(dir, `.bridge-agy-transcript-${id}.json`)

// app_data_dir CLI: ~/.gemini/antigravity-cli; точный путь приходит из хука.
// Читается только журнал внутри собственного HOME, с документированным суффиксом.
function checkedTranscript(dir: string, id: string, input: unknown): string {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Invalid native transcript path')
  const resolved = path.resolve(input)
  const relative = path.relative(homeOf(dir), resolved)
  const suffix = path.join('brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !resolved.endsWith(path.sep + suffix))
    throw new Error('Native transcript is outside the isolated home')
  return resolved
}

function savedTranscript(dir: string, id: string): string | undefined {
  try {
    return checkedTranscript(dir, id, JSON.parse(fs.readFileSync(pointer(dir, id), 'utf8')).path)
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

// Один relay используется всеми документированными hook/statusLine командами.
// Секрет только в окружении; argv и файлы команд не содержат его.
const RELAY = `import http from 'node:http';
let body=''; for await (const part of process.stdin) { body+=part; if(Buffer.byteLength(body)>1048576) process.exit(1); }
const fail=()=>{process.stdout.write(JSON.stringify({decision:'deny',reason:'Bridge hook unavailable'}));process.exitCode=1};
try {
 const req=http.request(process.env.BRIDGE_AGY_RELAY+'/'+process.argv[2],{method:'POST',headers:{authorization:'Bearer '+process.env.BRIDGE_AGY_SECRET,'content-type':'application/json'},timeout:5000},res=>{
  let answer='';res.on('data',part=>{answer+=part;if(answer.length>65536)res.destroy()});res.on('end',()=>{if(res.statusCode!==200)fail();else if(process.argv[2]!=='Status')process.stdout.write(answer)});res.on('error',fail);
 });req.on('timeout',()=>req.destroy());req.on('error',fail);req.end(body);
} catch {fail()}
`

async function launchAntigravity(launch: EngineLaunch): Promise<PtySession> {
  const { config, settingsDir, host, signal } = launch
  const developmentCli = devCli()
  await waitForDevCliStartup(developmentCli, signal)
  const home = homeOf(settingsDir)
  const gemini = path.join(home, '.gemini')
  const app = path.join(gemini, 'antigravity-cli')
  const globalConfig = path.join(gemini, 'config')
  fs.mkdirSync(app, { recursive: true, mode: 0o700 })
  fs.mkdirSync(globalConfig, { recursive: true, mode: 0o700 })
  const mcpEndpoint = await mcpIdentity(launch.tokenId, settingsDir)
  const secret = randomUUID()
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
    const input = supplied ? checkedTranscript(settingsDir, id, supplied) : savedTranscript(settingsDir, id)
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
  const relay = http.createServer(async (req, res) => {
    const reply = (value: object, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${secret}`) {
      reply({}, 403)
      return
    }
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1048576) throw new Error('Oversized hook')
        chunks.push(chunk)
      }
      const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!record(payload) || !session) throw new Error('Invalid hook')
      adopt(payload)
      switch (req.url) {
        case '/PreToolUse': {
          const call = payload.toolCall
          const name = record(call) ? call.name : undefined
          // Только шлюз Bridge. Окончательное разрешение/отказ принимает клиент
          // существующим mcp:call → mcp:response/mcp:denied, без второго диалога.
          const allowed =
            typeof name === 'string' &&
            name.startsWith('mcp__bridge__') &&
            session.registeredTools.some((tool) => `mcp__bridge__${tool.name}` === name)
          reply({
            decision: allowed ? 'auto_approve' : 'deny',
            reason: allowed ? 'Bridge client permission gateway' : 'Only registered Bridge MCP tools are permitted',
          })
          return
        }
        case '/PreInvocation':
          inTurn = true
          control?.nativeStatus('working')
          break
        case '/Stop':
          drain()
          if (payload.fullyIdle === true) {
            inTurn = false
            control?.nativeStatus('done')
          }
          break
        case '/Status': {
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
          else if (state === 'working' || state === 'tool_use' || state === 'reviewing')
            control?.nativeStatus('working')
          drain()
          break
        }
        case '/SessionStart':
          break
        default:
          reply({ decision: 'deny' }, 404)
          return
      }
      reply({ decision: 'allow' })
    } catch {
      diagnostic('invalid hook or status payload')
      reply({ decision: 'deny', reason: 'Bridge rejected hook payload' })
    }
  })
  relay.requestTimeout = 6000
  relay.headersTimeout = 6000
  let timer: NodeJS.Timeout | undefined
  const stop = () => {
    if (timer) clearInterval(timer)
    drain()
    relay.close()
    relay.closeAllConnections()
  }
  try {
    await new Promise<void>((resolve, reject) => {
      relay.once('error', reject)
      relay.listen(0, '127.0.0.1', resolve)
    })
    signal?.throwIfAborted()
    const address = relay.address()
    if (!address || typeof address === 'string') throw new Error('No hook relay address')
    const relayFile = path.join(settingsDir, '.bridge-agy-relay.mjs')
    fs.writeFileSync(relayFile, RELAY, { mode: 0o600 })
    // Обе оболочки поддерживают двойные кавычки; пути не содержат секретов.
    if (/["%$`\r\n]/.test(process.execPath + relayFile)) throw new Error('Unsafe relay command path')
    const command = (event: string) => `"${process.execPath}" "${relayFile}" ${event}`
    const hook = (event: string) => ({ type: 'command', command: command(event), timeout: 10 })
    fs.writeFileSync(
      path.join(globalConfig, 'hooks.json'),
      JSON.stringify({
        bridge: {
          SessionStart: [hook('SessionStart')],
          PreInvocation: [hook('PreInvocation')],
          PreToolUse: [{ matcher: '*', hooks: [hook('PreToolUse')] }],
          Stop: [hook('Stop')],
        },
      }),
      { mode: 0o600 },
    )
    fs.writeFileSync(
      path.join(globalConfig, 'mcp_config.json'),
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
    fs.writeFileSync(
      path.join(app, 'settings.json'),
      JSON.stringify({
        agentMode: '',
        toolPermission: 'request-review',
        permissions: {
          allow: ['mcp(bridge/*)'],
          deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)'],
          ask: [],
        },
        statusLine: { type: 'command', command: command('Status'), stack_with_default: true },
      }),
      { mode: 0o600 },
    )
    const env = buildInteractiveEnv()
    // HOME изолирован на томе сессий. Поддержку HOME реальным agy проверит владелец.
    env.HOME = home
    env.USERPROFILE = home
    env.BRIDGE_AGY_SECRET = secret
    env.BRIDGE_AGY_RELAY = `http://127.0.0.1:${address.port}`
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
    session = interactiveSession(launch, pty, secret, mcpEndpoint)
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
