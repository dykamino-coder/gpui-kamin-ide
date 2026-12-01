// Только изолированные тесты. Хуки/настройки повторяют документацию Google;
// схема содержимого transcript.jsonl — гипотеза, которую проверит владелец.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { exec, spawn } from 'node:child_process'

const home = process.env.HOME
const isolated = process.env.BRIDGE_FAKE_CLI_HOME
if (
  process.env.BRIDGE_DEV_FAKE_CLI !== '1' ||
  !['test', 'development'].includes(process.env.NODE_ENV) ||
  !home ||
  !isolated ||
  !path.isAbsolute(isolated) ||
  !path.relative(isolated, home) ||
  path.relative(isolated, home).startsWith('..') ||
  path.isAbsolute(path.relative(isolated, home))
) {
  throw new Error('Fake Antigravity requires an isolated session home')
}
const args = process.argv.slice(2)
if (args.some((a) => ['-p', '--output-format', 'acp'].includes(a))) throw new Error('Interactive fixture only')
// Настройки запуска из описания движка (смысл имён подтверждает только живой запуск).
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== '1' || process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== '1')
  throw new Error('Fake Antigravity expects the engine launch settings')
const value = (flag) => args[args.indexOf(flag) + 1]
// Выдуманный каталог в формате `agy models`: вариант усилия — суффикс id.
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const CATALOG = [
  ['fake-pro-low', 'Fake Pro (Low)'],
  ['fake-pro-medium', 'Fake Pro (Medium)'],
  ['fake-pro-high', 'Fake Pro (High)'],
  ['fake-flash', 'Fake Flash'],
  ['fake-google-model', 'Fake Google Model'],
]
const variant = (id, level) => {
  const family = /^(.+)-(?:low|medium|high|xhigh|max)$/.exec(id)?.[1]
  return family && CATALOG.some(([m]) => m === `${family}-${level}`) ? `${family}-${level}` : null
}
const fail = (message) => {
  process.stderr.write(`Error: ${message}\n`)
  process.exit(1)
}
if (args[0] === 'models') {
  process.stdout.write(`Fetching available models...\n${CATALOG.map((row) => row.join('\t')).join('\n')}\n`)
  process.exit(0)
}
// Отказы настоящего agy 1.5.20 на флагах запуска (строки его ошибок).
if (args.includes('--effort')) {
  const effort = value('--effort')
  const flagModel = args.includes('--model') ? value('--model') : 'fake-google-model'
  const own = /-(low|medium|high|xhigh|max)$/.exec(flagModel)?.[1]
  if (!LEVELS.includes(effort)) fail(`invalid --effort "${effort}" (valid: ${LEVELS.join(', ')})`)
  if (own && own !== effort) fail(`--model ${flagModel} conflicts with --effort=${effort}`)
  if (!own) fail(`--effort is not supported for model "${flagModel}"`)
  if (!variant(flagModel, effort)) fail(`--effort=${effort} is not supported for model "${flagModel}"`)
}
const id = args.includes('--conversation') ? value('--conversation') : randomUUID()
if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid fake native id')
let model = args.includes('--model') ? value('--model') : 'fake-google-model'
// Общий дом сервера: настройки, хуки, вход и журналы. Каталог сессии (cwd) — workspace.
const app = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(home, '.gemini', 'antigravity-cli')
const globalConfig = path.join(home, '.gemini', 'config')
const workspace = process.cwd()
const hooks = JSON.parse(fs.readFileSync(path.join(globalConfig, 'hooks.json'), 'utf8')).bridge
const settings = JSON.parse(fs.readFileSync(path.join(app, 'settings.json'), 'utf8'))
const mcp = JSON.parse(fs.readFileSync(path.join(workspace, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.bridge
// Поддельная учётная запись: файловое хранение в общем доме, как ожидается от
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE (путь настоящего CLI не установлен).
const credentials = path.join(app, 'fake-oauth-token.json')
const state = (name) => path.join(workspace, name)
// Тесты сверяют флаги запуска (--model, --effort, --conversation).
fs.writeFileSync(state('fake-args.json'), JSON.stringify(args))
const transcript = path.join(app, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
if (args.includes('--conversation') && !fs.existsSync(transcript)) throw new Error('No conversation found')
fs.mkdirSync(path.dirname(transcript), { recursive: true })
const common = () => ({
  conversationId: id,
  workspacePaths: [process.cwd()],
  transcriptPath: transcript,
  modelName: model,
})
const command = (cmd, data) =>
  new Promise((resolve, reject) => {
    const child = exec(cmd, { windowsHide: true, timeout: 7000 }, (error, stdout) => {
      if (error) {
        reject(error)
        return
      }
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : {})
      } catch (e) {
        reject(e)
      }
    })
    child.stdin.end(JSON.stringify(data))
  })
async function hook(event, extra = {}) {
  const item = hooks[event][0]
  return command((item.hooks?.[0] ?? item).command, { ...common(), ...extra })
}
const status = (agent_state) =>
  command(settings.statusLine.command, {
    conversation_id: id,
    transcript_path: transcript,
    agent_state,
    model: { id: model, display_name: model, effort: null },
  })
const append = (row) =>
  fs.appendFileSync(transcript, `${JSON.stringify({ ...row, timestamp: new Date().toISOString(), model })}\n`)
let rpcId = 0
async function rpc(method, params) {
  const response = await fetch(mcp.serverUrl, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  if (!response.ok) throw new Error('Fake MCP gateway rejected request')
  return response.json()
}
await hook('SessionStart')
await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'fake-agy', version: '0' },
})
await rpc('tools/list', {})
await status('idle')
const signedIn = () => fs.existsSync(credentials)
process.stdout.write(`Fake agy interactive console (${id}) ${signedIn() ? 'signed-in' : 'signed-out'}\r\nagy> `)
process.stdin.setRawMode?.(true)
process.stdin.resume()
let child
async function turn(text) {
  if (text === '/exit') {
    child?.kill()
    process.exit(0)
  }
  if (text === '/auth') {
    // Сначала ссылка в консоли (худший порядок для Bridge), затем состояние.
    process.stdout.write('\r\nSign in on another device: https://accounts.google.com/fake-bridge-login\r\nPaste code: ')
    await status('authenticating')
    return
  }
  if (text.startsWith('/login ')) {
    fs.writeFileSync(credentials, JSON.stringify({ refresh_token: text.slice(7) }), { mode: 0o600 })
    process.stdout.write('\r\nsigned-in\r\nagy> ')
    return
  }
  if (text.startsWith('/effort ')) {
    // agy ≥ 1.1.5: `/effort <level>` switches the model's effort variant in place.
    const next = variant(model, text.slice(8).trim())
    if (next) {
      model = next
      fs.writeFileSync(state('fake-model.txt'), model)
    }
    process.stdout.write(`\r\n${next ? `Effort set: ${model}` : 'Effort not available'}\r\nagy> `)
    return
  }
  if (text === '/whoami') {
    process.stdout.write(`\r\n${signedIn() ? 'signed-in' : 'signed-out'}\r\nagy> `)
    return
  }
  if (text === '/relay-down') {
    // Хуки дальше идут в закрытый порт: Bridge недоступен.
    process.env.BRIDGE_AGY_HOOK_BASE = 'http://127.0.0.1:1/api/hooks/down'
    process.stdout.write('\r\nagy> ')
    return
  }
  if (text === '/child') {
    child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true })
    fs.writeFileSync(state('fake-child.pid'), String(child.pid))
    return
  }
  await hook('PreInvocation', { invocationNum: 1, initialNumSteps: 0 })
  append({ type: 'user', content: text })
  if (text.startsWith('fail')) {
    // docs/hooks: a system error ends the turn with terminationReason ERROR and `error`.
    await status('error')
    await hook('Stop', {
      executionNum: 1,
      terminationReason: 'ERROR',
      error: 'RESOURCE_EXHAUSTED (429): fake quota exceeded',
      fullyIdle: true,
    })
    process.stdout.write('\r\nError: fake quota exceeded\r\nagy> ')
    return
  }
  if (text === 'slow') {
    // Runs until the user interrupts (docs/cli/reference: Ctrl+C interrupts the turn).
    busy = true
    fs.writeFileSync(state('fake-slow.running'), '')
    while (!canceled) await new Promise((resolve) => setTimeout(resolve, 20))
    busy = false
    canceled = false
    await status('idle')
    await hook('Stop', { executionNum: 1, terminationReason: 'USER_CANCELED', fullyIdle: true })
    process.stdout.write('\r\nInterrupted\r\nagy> ')
    return
  }
  if (text.startsWith('tool ') || text === 'native') {
    const name = text === 'native' ? 'run_command' : 'mcp__bridge__Read'
    const input = { path: text.endsWith('deny') ? 'denied.txt' : 'allowed.txt' }
    const permission = await hook('PreToolUse', { toolCall: { name, args: input }, stepIdx: 1 })
    if (permission.decision === 'auto_approve') {
      const callId = randomUUID()
      append({ type: 'tool_use', id: callId, name, args: input })
      const result = await rpc('tools/call', { name: 'Read', arguments: input })
      append({ type: 'tool_result', id: callId, content: JSON.stringify(result.result ?? result.error) })
    } else append({ type: 'assistant', content: 'Native tool denied by Bridge hook' })
  }
  append({ type: 'assistant', content: `Fake response: ${text}` })
  // Idle не завершает ход, пока Stop.fullyIdle не подтвердит конец.
  await status('idle')
  await hook('Stop', { executionNum: 1, terminationReason: 'completed', fullyIdle: false })
  if (text === 'wait for Stop') {
    fs.writeFileSync(state('fake-stop.pending'), '')
    while (!fs.existsSync(state('fake-stop.release'))) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await new Promise((resolve) => setTimeout(resolve, 40))
  // Пессимистично (как у Claude): любой блокирующий ответ Stop продолжает цикл.
  // По docs/hooks продолжает только decision "continue"; предел — против зацикливания теста.
  let loops = 0
  for (;;) {
    const answer = await hook('Stop', { executionNum: loops + 1, terminationReason: 'completed', fullyIdle: true })
    if (!['continue', 'deny', 'block'].includes(answer?.decision) || ++loops >= 3) break
  }
  fs.writeFileSync(state('fake-stop-loops'), String(loops))
  process.stdout.write(`\r\nturn-end ${text}\r\nagy> `)
}
let line = ''
let queue = Promise.resolve()
let busy = false
let canceled = false
let exitArmedAt = 0
process.stdin.on('data', (chunk) => {
  // Протокол терминала содержит ESC/BEL: это не пользовательский текст.
  /* eslint-disable no-control-regex */
  const data = chunk
    .toString()
    .replace(/\x1b\[(?:200|201)~/g, '')
    .replace(/\x1b\]7501;[^\x07]*(?:\x07|\x1b\\)/g, '')
  /* eslint-enable no-control-regex */
  for (const char of data) {
    if (char === '\x03') {
      // docs/cli/reference: Ctrl+C interrupts a running turn; with nothing
      // running, a second press exits the CLI.
      if (busy) {
        canceled = true
        continue
      }
      if (Date.now() - exitArmedAt < 2000) {
        child?.kill()
        process.exit(130)
      }
      exitArmedAt = Date.now()
      process.stdout.write('\r\nPress Ctrl+C again to exit\r\nagy> ')
      continue
    }
    if (char === '\r' || char === '\n') {
      const text = line
      line = ''
      if (text)
        queue = queue
          .then(() => turn(text))
          .catch((error) => {
            process.stderr.write(`Fake agy failed: ${error.message}\n`)
            process.exit(1)
          })
    } else if (char === '\x15') line = ''
    else if (char === '\x7f') line = line.slice(0, -1)
    else line += char
  }
})
process.on('SIGTERM', () => {
  child?.kill()
  process.exit(0)
})
process.on('exit', () => child?.kill())
