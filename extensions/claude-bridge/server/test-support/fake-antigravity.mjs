// Только изолированные тесты. Хуки и настройки — по документации Google;
// строки transcript.jsonl — шаги траектории в формате agy 1.5.20 (antigravity-steps.ts).
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import Database from 'better-sqlite3'
import { composerInput, composerText } from './composer-input.mjs'
import { scrollingPromptChunks, splitScrollingPrompt } from './antigravity-scrolling-prompt.mjs'

const home = process.env.HOME
const isolated = process.env.BRIDGE_FAKE_CLI_HOME
const harness = process.env.BRIDGE_DEV_FAKE_CLI === '1' && ['test', 'development'].includes(process.env.NODE_ENV)
// The card's version probe runs in the server's own home and touches no file.
if (harness && process.argv[2] === '--version') {
  process.stdout.write('agy 0.0.0-fake\n')
  process.exit(0)
}
if (
  !harness ||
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
// agy's `/usage` in print mode with JSON output: no model turn (agy 1.5.21
// answers num_turns 0). The one print-mode command Bridge runs.
if (args.join(' ') === '--output-format json -p /usage') {
  if (process.env.FAKE_AGY_SIGNED_OUT === '1') {
    process.stderr.write('Error: Please sign in\n')
    process.exit(1)
  }
  const bucket = (id, name, description, window, remaining_fraction) => ({
    id,
    name,
    description,
    window,
    remaining_fraction,
    // agy's format (live 1.5.21, 02.12): UTC "MM/DD/YYYY HH:MM:SS".
    reset_time: process.env.FAKE_AGY_QUOTA_COUNTDOWN === '1' ? '01/01/1970 00:00:00' : '01/01/2099 05:00:00',
  })
  process.stdout.write(
    `${JSON.stringify({
      conversation_id: '',
      status: 'SUCCESS',
      num_turns: 0,
      command: {
        name: 'usage',
        data: {
          description: 'Invented quota',
          groups: [
            {
              name: 'Fake models',
              // As agy's: the group's description lists the models it counts.
              description: 'Models within this group: Fake Pro, Fake Flash, Fake Google Model',
              buckets: [
                // Ids as agy's Gemini group names them (gemini-5h, gemini-weekly).
                bucket('gemini-weekly', 'Fake weekly', 'Fake weekly limit', 'weekly', 0.75),
                bucket('gemini-5h', 'Fake hourly', '', '5h', 0.5),
              ],
            },
          ],
        },
      },
    })}\n`,
  )
  process.exit(0)
}
// Настройки запуска из описания движка (смысл имён подтверждает только живой запуск).
if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== '1' || process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true')
  throw new Error('Fake Antigravity expects the engine launch settings')
const value = (flag) => args[args.indexOf(flag) + 1]
// The model agy runs without --model (test option: a default with effort variants).
const DEFAULT_MODEL = process.env.FAKE_AGY_DEFAULT_MODEL || 'fake-google-model'
// `agy --output-format json -p /model`: a command, not a model turn (agy 1.5.21 shape).
// A model picked with agy's `/model` (here: `model` of its settings.json) is
// the one it reports; a signed-out account fails like its `/usage`.
if (args.join(' ') === '--output-format json -p /model') {
  if (process.env.FAKE_AGY_SIGNED_OUT === '1') {
    process.stderr.write('Error: Please sign in\n')
    process.exit(1)
  }
  let picked
  try {
    const appDir = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(home, '.gemini', 'antigravity-cli')
    picked = JSON.parse(fs.readFileSync(path.join(appDir, 'settings.json'), 'utf8')).model || undefined
  } catch {
    picked = undefined
  }
  const id = picked ?? DEFAULT_MODEL
  process.stdout.write(
    JSON.stringify({
      conversation_id: '',
      status: 'SUCCESS',
      response: `${id}\t${id}\n`,
      num_turns: 0,
      command: { name: 'model', data: { id, label: id, effort: '', is_default: !picked } },
    }) + '\n',
  )
  process.exit(0)
}
if (args.some((a) => ['-p', '--output-format', 'acp'].includes(a))) throw new Error('Interactive fixture only')
// Выдуманный каталог в формате `agy models`: вариант усилия — суффикс id.
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const CATALOG = [
  ['gemini-4-neon-low', 'Gemini 4 Neon (Low)'],
  ['gemini-4-neon-high', 'Gemini 4 Neon (High)'],
  ['gemini-4-carbon-low', 'Gemini 4 Carbon (Low)'],
  ['gemini-4-carbon-high', 'Gemini 4 Carbon (High)'],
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
// `agy login --status`, as agy 1.6.1 answers it.
if (args.join(' ') === 'login --status') {
  if (process.env.FAKE_AGY_LOGIN_STATUS === 'unverified')
    fail('could not verify saved credentials: network is unreachable')
  if (process.env.FAKE_AGY_LOGIN_STATUS === 'signed-out') fail(`not signed in; run 'agy login' to sign in`)
  process.stdout.write('Signed in as fake@example.test\n')
  process.exit(0)
}
// Test option: a signed-out account, as `agy models` answers then.
if (args[0] === 'models' && process.env.FAKE_AGY_SIGNED_OUT === '1') fail('Please sign in')
if (args[0] === 'models') {
  process.stdout.write(`Fetching available models...\n${CATALOG.map((row) => row.join('\t')).join('\n')}\n`)
  process.exit(0)
}
// `agy conversations clean --yes <id>...` as agy 1.5.21 live (02.12): only the
// named database goes and brain/<id> stays; an unknown id deletes nothing and
// fails `conversation "<id>" not found`; no id and no filter is refused.
// FAKE_AGY_CLEAN_FAIL=1: the command fails for another reason.
if (args[0] === 'conversations' && args[1] === 'clean') {
  const appDir = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(home, '.gemini', 'antigravity-cli')
  if (!args.includes('--yes')) fail('confirmation required')
  if (process.env.FAKE_AGY_CLEAN_FAIL === '1') fail('database is locked')
  const ids = args.slice(2).filter((a) => !a.startsWith('-'))
  if (!ids.length) fail('specify at least one filter (--older-than, --keep-recent, --min-size, or conversation IDs)')
  for (const id of ids)
    if (!fs.existsSync(path.join(appDir, 'conversations', `${id}.db`))) fail(`conversation "${id}" not found`)
  for (const id of ids) {
    fs.rmSync(path.join(appDir, 'conversations', `${id}.db`), { force: true })
    fs.appendFileSync(path.join(appDir, 'fake-cleaned.txt'), `${id}\n`)
  }
  process.exit(0)
}
// agy 1.5.20: `--mode` takes accept-edits, auto or plan.
if (args.includes('--mode') && !['accept-edits', 'auto', 'plan'].includes(value('--mode')))
  fail(`invalid --mode ${value('--mode')}`)
// Отказы настоящего agy 1.5.20 на флагах запуска (строки его ошибок).
if (args.includes('--effort')) {
  const effort = value('--effort')
  const flagModel = args.includes('--model') ? value('--model') : DEFAULT_MODEL
  const own = /-(low|medium|high|xhigh|max)$/.exec(flagModel)?.[1]
  if (!LEVELS.includes(effort)) fail(`invalid --effort "${effort}" (valid: ${LEVELS.join(', ')})`)
  // Without --model the level picks the default model's variant.
  if (own && own !== effort && args.includes('--model')) fail(`--model ${flagModel} conflicts with --effort=${effort}`)
  if (!own) fail(`--effort is not supported for model "${flagModel}"`)
  if (!variant(flagModel, effort)) fail(`--effort=${effort} is not supported for model "${flagModel}"`)
}
// `let`: /clear starts another conversation in the same process.
let id = args.includes('--conversation') ? value('--conversation') : randomUUID()
if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid fake native id')
let model = args.includes('--model')
  ? value('--model')
  : args.includes('--effort')
    ? variant(DEFAULT_MODEL, value('--effort'))
    : DEFAULT_MODEL
// Общий дом сервера: настройки, хуки, вход и журналы. Каталог сессии (cwd) — workspace.
const app = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(home, '.gemini', 'antigravity-cli')
const globalConfig = path.join(home, '.gemini', 'config')
const workspace = process.cwd()
const hooks = JSON.parse(fs.readFileSync(path.join(globalConfig, 'hooks.json'), 'utf8')).bridge
// Like agy: its settings.json, with the `--settings` keys of this session on top.
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}
const settings = {
  ...readJson(path.join(app, 'settings.json')),
  ...(args.includes('--settings') ? JSON.parse(fs.readFileSync(value('--settings'), 'utf8')) : {}),
}
const mcp = JSON.parse(fs.readFileSync(path.join(workspace, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.bridge
// Поддельная учётная запись: файловое хранение в общем доме под
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE, тот же путь, что у agy 1.5.20 после входа.
const credentials = path.join(app, 'antigravity-oauth-token')
const state = (name) => path.join(workspace, name)
// Parse the native discovery files, rather than reading Bridge's sync snapshot.
let configuration
let reloads = 0
function loadConfiguration() {
  const assets = { rules: {}, skills: {}, agents: {} }
  const read = (dir, kind, prefix = '', namespace = '') => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) read(file, kind, `${prefix}${entry.name}/`, namespace)
      else if (entry.name.endsWith('.md')) {
        const text = fs.readFileSync(file, 'utf8')
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
        const meta = front ? parse(front[1]) : {}
        if (kind === 'skills' && (entry.name !== 'SKILL.md' || !meta.name || !meta.description)) continue
        if (kind === 'agents' && meta.subagent !== true) continue
        if (kind === 'agents' && meta.tools?.some((tool) => tool.startsWith('mcp_')))
          throw new Error('MCP tools are not native agent components')
        assets[kind][namespace + (meta.name ?? `${prefix}${entry.name}`)] = {
          meta,
          body: front ? text.slice(front[0].length) : text,
        }
      }
    }
  }
  for (const kind of Object.keys(assets)) read(path.join(workspace, '.agents', kind), kind)
  for (const entry of readJson(path.join(workspace, '.agents', 'plugins.json')).entries ?? [])
    for (const kind of Object.keys(assets)) read(path.join(entry.path, kind), kind, '', `${path.basename(entry.path)}:`)
  configuration = { ...assets, instructions: fs.readFileSync(path.join(workspace, 'GEMINI.md'), 'utf8'), reloads }
  fs.writeFileSync(state('fake-configuration.json'), JSON.stringify(configuration))
}
loadConfiguration()
// A CLI stuck in a question that does not exit on a polite signal (test option).
const holdSignals = process.env.FAKE_AGY_HOLD_SIGNALS === '1'
if (holdSignals) for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => {})
// agy 1.5.20 asks "Do you trust the contents of this project?" before it opens
// a working directory missing from `trustedWorkspaces` of its settings.json, and
// reports the question as Program Status `state=blocked:kind=permission`. Enter
// takes the highlighted "Yes, I trust this folder" and agy saves the folder.
// Whatever reaches the dialog is kept for the tests.
async function ask(question, onYes) {
  const msg = Buffer.from(question).toString('base64')
  process.stdout.write(`\x1b]7501;state=blocked:kind=permission:app=antigravity:msg=${msg}\x07`)
  process.stdout.write(
    `Accessing workspace:\r\n${workspace}\r\n${question}\r\n> Yes, I trust this folder\r\n  No, exit\r\n`,
  )
  process.stdin.setRawMode?.(true)
  process.stdin.resume()
  await new Promise((resolve) => {
    const answer = (chunk) => {
      fs.appendFileSync(state('fake-dialog-input.txt'), chunk.toString())
      if (!chunk.toString().includes('\r')) return
      process.stdin.off('data', answer)
      resolve()
    }
    process.stdin.on('data', answer)
  })
  onYes()
}
if (!(settings.trustedWorkspaces ?? []).includes(workspace))
  await ask('Do you trust the contents of this project?', () => {
    const saved = readJson(path.join(app, 'settings.json'))
    saved.trustedWorkspaces = [...(saved.trustedWorkspaces ?? []), workspace]
    fs.writeFileSync(path.join(app, 'settings.json'), JSON.stringify(saved, null, 2))
  })
// Any other question before the prompt (test option): Bridge cannot answer it in the chat.
if (process.env.FAKE_AGY_STARTUP_QUESTION) await ask(process.env.FAKE_AGY_STARTUP_QUESTION, () => {})
// Тесты сверяют флаги запуска (--model, --effort, --conversation).
// The --settings file is recorded on its own (fake-session-settings.json).
const settingsAt = args.indexOf('--settings')
fs.writeFileSync(
  state('fake-args.json'),
  JSON.stringify(settingsAt < 0 ? args : [...args.slice(0, settingsAt), ...args.slice(settingsAt + 2)]),
)
if (settingsAt >= 0) fs.copyFileSync(value('--settings'), state('fake-session-settings.json'))
// The compaction point agy 1.5.20 reads from its environment.
fs.writeFileSync(state('fake-auto-compact.txt'), process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? '')
const transcriptOf = (conversation) =>
  path.join(app, 'brain', conversation, '.system_generated', 'logs', 'transcript_full.jsonl')
let transcript = transcriptOf(id)
// agy keeps each conversation's steps in conversations/<id>.db (clean deletes
// it); --conversation opens that database, also one Bridge seeded itself.
const databaseOf = (conversation) => path.join(app, 'conversations', `${conversation}.db`)
if (args.includes('--conversation') && !fs.existsSync(transcript) && !fs.existsSync(databaseOf(id)))
  throw new Error('No conversation found')
const createConversation = () => {
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.mkdirSync(path.join(app, 'conversations'), { recursive: true })
  const db = new Database(databaseOf(id))
  try {
    // The tables of agy's own store that its steps go to (antigravity-journal.ts).
    db.exec(`CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY,step_type integer NOT NULL DEFAULT 0,
      status integer NOT NULL DEFAULT 0,has_subtrajectory numeric NOT NULL DEFAULT false,metadata blob,
      error_details blob,permissions blob,task_details blob,render_info blob,step_payload blob,
      step_format integer NOT NULL DEFAULT 0)`)
    if (!db.pragma('user_version', { simple: true })) db.pragma('user_version = 1')
  } finally {
    db.close()
  }
}
createConversation()
// The transcript path the hooks and the status line report (test option). agy
// 1.5.21 also keeps chunk files beside transcript.jsonl
// (logs/chunks/transcript/00000000.jsonl); which path its payloads carry was not
// recorded on the acceptance server, where Bridge refused every such payload.
const reportedOf = (file) =>
  process.env.FAKE_AGY_REPORTED_TRANSCRIPT === 'chunk'
    ? path.join(path.dirname(file), 'chunks', 'transcript', '00000000.jsonl')
    : file
let reported = reportedOf(transcript)
// Field names as the agy 1.5.21 binary tags them (json:"transcript_path", "workspace_paths").
const common = () => ({
  conversationId: id,
  workspace_paths: [process.cwd()],
  transcript_path: reported,
  modelName: model,
})
const runRelay = promisify(execFile)
async function command(cmd, data) {
  // Only the two quoted paths emitted by relayCommand. A shell killed at
  // teardown can strand its suspended child before Node even starts.
  const match = /^"([^"]+)" "([^"]+)"$/.exec(cmd)
  if (!match || match[1] !== process.execPath) throw new Error('Unexpected hook command')
  const task = runRelay(match[1], [match[2]], { windowsHide: true })
  // Teardown owns these exact child PIDs, including a relay interrupted when
  // its parent PTY exits. Never discover processes by command-line substring.
  const ledger = state(`fake-relay-${task.child.pid}.pid`)
  fs.writeFileSync(ledger, String(task.child.pid))
  task.child.once('exit', () => fs.rmSync(ledger, { force: true }))
  task.child.stdin.end(JSON.stringify(data))
  const { stdout } = await task
  return stdout.trim() ? JSON.parse(stdout) : {}
}
async function hook(event, extra = {}) {
  if (!hooks[event]?.length) return {}
  const item = hooks[event][0]
  return command((item.hooks?.[0] ?? item).command, { ...common(), ...extra })
}
// agy 1.5.21 reports `model: null` in the status line until a turn ran.
let ranTurn = false
let turns = 0
// FAKE_AGY_COST=1: agy's StatusLineData.cost {total_usd, subagent_usd,
// estimated}, an invented 1.25 cents per turn; absent before the first turn.
const cost = () =>
  process.env.FAKE_AGY_COST === '1' && turns > 0
    ? { cost: { total_usd: 0.0125 * turns, subagent_usd: 0, estimated: true } }
    : {}
// The simulated compaction ceiling can be lower than the model context size.
// current_usage is null before the first turn and counts only the latest turn.
const SIZE = Number(process.env.FAKE_AGY_CONTEXT_SIZE) || 1048576
const contextWindow = () =>
  process.env.FAKE_AGY_CONTEXT === '1'
    ? {
        context_window: {
          total_input_tokens: turns ? 30000 + 100 * turns : 0,
          total_output_tokens: turns ? 23 : 0,
          context_window_size: SIZE,
          used_percentage: turns
            ? ((30000 + 100 * turns) / Math.min(SIZE, Number(process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE) || SIZE)) * 100
            : 0,
          remaining_percentage: turns ? 100 - ((30000 + 100 * turns) / SIZE) * 100 : 100,
          current_usage: turns
            ? { input_tokens: 22000, output_tokens: 23, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
            : null,
        },
      }
    : {}
const status = (agent_state) =>
  process.env.FAKE_AGY_NO_INITIAL_STATUS === '1' && !ranTurn
    ? Promise.resolve()
    : command(settings.statusLine.command, {
        conversation_id: id,
        transcript_path: reported,
        agent_state,
        ...cost(),
        ...contextWindow(),
        model: ranTurn ? { id: model, display_name: model, effort: null } : null,
        // Invented buckets in agy's StatusLineData.quota shape; one disabled.
        quota: {
          'gemini-weekly': { remaining_fraction: 0.75, reset_in_seconds: 3600, disabled: false },
          'gemini-5h': { remaining_fraction: 0.5, reset_in_seconds: 600, disabled: false },
          fake_pool_off: { remaining_fraction: 1, disabled: true },
        },
      })
/** The database's next step index: agy numbers on after the steps it holds. */
const storedSteps = () => {
  const db = new Database(databaseOf(id), { readonly: true })
  try {
    return db.prepare('SELECT COALESCE(MAX(idx),-1)+1 AS n FROM steps').get().n
  } finally {
    db.close()
  }
}
let stepIndex = Math.max(
  fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).length : 0,
  storedSteps(),
)
// Minimal protobuf for the stored step: its type and text where agy keeps them
// (USER_INPUT 19 → user_response 2, PLANNER_RESPONSE 20 → response 1).
const varint = (n) => {
  const out = []
  do {
    out.push((n & 127) | (n > 127 ? 128 : 0))
    n >>>= 7
  } while (n)
  return Buffer.from(out)
}
const field = (n, value) => Buffer.concat([varint(n * 8 + 2), varint(Buffer.byteLength(value)), Buffer.from(value)])
const STORED = { USER_INPUT: [14, 19, 2], PLANNER_RESPONSE: [15, 20, 1] }
// Одна строка — один завершённый шаг: {step_index, source, type, status, created_at, ...}.
// FAKE_AGY_REWIND_REWRITE: a rewind rewrites the file in place with the new
// message (the steps from the rewound one replaced), not shorter than before
// when the message is long, instead of appending as agy 1.5.20 does live.
let rewriteFrom = null
const step = (type, source, extra = {}) => {
  const stored = STORED[type]
  if (stored) {
    const [stepType, body, text] = stored
    const payload = Buffer.concat([varint(8), varint(stepType), field(body, field(text, extra.content ?? ''))])
    const db = new Database(databaseOf(id))
    try {
      db.prepare('INSERT OR REPLACE INTO steps (idx,step_type,status,step_payload) VALUES (?,?,3,?)').run(
        stepIndex,
        stepType,
        payload,
      )
    } finally {
      db.close()
    }
  }
  const record = `${JSON.stringify({ step_index: stepIndex++, source, type, status: 'DONE', created_at: new Date().toISOString(), ...extra })}\n`
  if (rewriteFrom === null) return fs.appendFileSync(transcript, record)
  const kept = fs
    .readFileSync(transcript, 'utf8')
    .split('\n')
    .filter((row) => row && JSON.parse(row).step_index < rewriteFrom)
  rewriteFrom = null
  fs.writeFileSync(transcript, kept.map((row) => `${row}\n`).join('') + record)
}
const respond = (extra) =>
  step('PLANNER_RESPONSE', 'MODEL', { model, input_tokens: 120, cache_read_tokens: 30, output_tokens: 15, ...extra })
let rpcId = 0
async function rpc(method, params) {
  const response = await fetch(mcp.serverUrl, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  if (!response.ok) throw new Error(`Fake MCP gateway rejected request: ${response.status}`)
  const text = await response.text()
  // Streamable HTTP: долгий вызов приходит потоком SSE, ответ — последний data.
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return JSON.parse(text)
  const data = text.split('\n').filter((line) => line.startsWith('data:'))
  return JSON.parse(data.at(-1).slice(5))
}
// agy 1.5.20 reports its starting state as `authenticating` (the zero value of
// its UI state) while it loads a valid token, then `initializing`, then idle.
// Test option: a start that never gets past it (no link, no other state).
// FAKE_AGY_STUCK_START: a setup that never reaches the prompt and asks nothing
// Bridge could read. `silent` reports no state at all (a first-run screen);
// `initializing` loads its token and then stays there.
const stayStuck = () => new Promise(() => setInterval(() => {}, 1000))
if (process.env.FAKE_AGY_STUCK_START === 'silent') await stayStuck()
if (
  fs.existsSync(credentials) ||
  process.env.FAKE_AGY_STUCK_AUTH === '1' ||
  process.env.FAKE_AGY_EXTERNAL_LOGIN === '1'
) {
  // agy 1.5.20 under "Signing in..." also reports `blocked:kind=auth` while it
  // loads a valid token (seen live 01.12), then goes on to its prompt (test option).
  if (process.env.FAKE_AGY_SIGNING_IN_BLOCKED === '1')
    process.stdout.write(
      `Signing in...\r\n\x1b]7501;state=blocked:kind=auth:app=antigravity:msg=${Buffer.from('Sign in required').toString('base64')}\x07`,
    )
  await status('authenticating')
}
if (process.env.FAKE_AGY_STUCK_AUTH === '1') {
  process.stdout.write('fake-auth-stuck\r\n')
  await stayStuck()
}
await hook('SessionStart')
await status('initializing')
if (process.env.FAKE_AGY_STUCK_START === 'initializing') await stayStuck()
// agy 1.5.20 connects the MCP servers of .agents/mcp_config.json only for its
// /mcp panel or while a turn is prepared, and that turn does not wait for them
// (non-blocking turn load): the first turn of a process gets the gateway's
// tools only when /mcp loaded them before (live turns 8–11, probe 01.12).
let listed = new Set()
let declared = new Set()
let connecting
const connect = () =>
  (connecting ??= (async () => {
    await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'fake-agy', version: '0' },
    })
    // Как настоящий клиент MCP: вызывает только инструменты из tools/list шлюза.
    listed = new Set(((await rpc('tools/list', {})).result?.tools ?? []).map((tool) => tool.name))
    // On the stand (agy 1.5.20) the model got no declaration for a Bridge tool that
    // mcp_config.json does not mark `tools.<name>.eager` (agy's McpServer.tools
    // map); the rest are loaded on demand, and the model then answered without
    // calling one (live turns 6–10). Only marked tools are declared here.
    declared = new Set(
      Object.entries(mcp.tools ?? {})
        .filter(([name, options]) => options?.eager === true && listed.has(name))
        .map(([name]) => name),
    )
  })())
// The /mcp panel takes the keys until Esc closes it.
let panel = false
let mcpReady = false
// `silent-once`: only the first /mcp of this process is `silent`.
let panelMode = process.env.FAKE_AGY_MCP_PANEL ?? ''
let panelsOpened = 0
const openPanelMode = () =>
  process.env.FAKE_AGY_MCP_PANEL === 'silent-once' ? (panelsOpened++ ? '' : 'silent') : panelMode
// Footer of agy's prompt; Bridge waits for it before typing (AGY_PROMPT_READY).
// Keep the input row empty. A readiness marker after `>` becomes part of the draft.
const identicalPrompt = () => fs.existsSync(state('fake-identical-prompt'))
const scrollingPrompt = () => fs.existsSync(state('fake-scrolling-prompt'))
splitScrollingPrompt(process.stdout, scrollingPrompt)
let identicalPainted = false
const promptFrame = () => {
  const name = CATALOG.find(([id]) => id === model)?.[1] ?? model
  const variant = /^(.*)\s+\(([^()]*)\)$/.exec(name)
  const footer = variant ? `${variant[1]} · ${model.slice(model.lastIndexOf('-') + 1)}` : name
  if (scrollingPrompt()) return scrollingPromptChunks(footer).join('')
  // Повторная полная печать редактора без изменения текста, как у дифференциального рендера.
  if (identicalPrompt()) {
    const frame = `\x1b[10;1H─────────────────────────\x1b[11;1H> \x1b[12;1H─────────────────────────\x1b[13;1H? for shortcuts ${footer}\x1b[11;3H`
    fs.writeFileSync(state('fake-prompt-frame'), frame)
    return frame
  }
  return `\r\n\x1b[J─────────────────────────\r\n> \r\n─────────────────────────\r\n? for shortcuts ${args.includes('--mode') ? `${value('--mode')} · ` : ''}${footer}\x1b[2A\r\x1b[2C`
}
await status('idle')
const signedIn = () => fs.existsSync(credentials)
process.stdout.write(
  `Fake agy interactive console (${id}) ${signedIn() ? 'signed-in' : 'signed-out'}\r\n${promptFrame()}`,
)
process.stdin.setRawMode?.(true)
process.stdin.resume()
let child
let forkAfterRewind = false
function nativeLog(text) {
  const now = new Date()
  const pad = (n, width = 2) => String(n).padStart(width, '0')
  const stamp = `I${pad(now.getMonth() + 1)}${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}000    3280 fake.go:1] `
  fs.appendFileSync(value('--log-file'), text.replace(/^(?=.)/gm, stamp))
}
async function turn(text) {
  // Commit the current editor before appending output, as the native renderer
  // does. Otherwise an old lower border becomes part of the notification.
  process.stdout.write(identicalPrompt() ? (identicalPainted ? '\x1b[H' : '\x1b[H\x1b[2J') : '\x1b[J')
  identicalPainted ||= identicalPrompt()
  if (forkAfterRewind && !text.startsWith('/')) {
    forkAfterRewind = false
    id = randomUUID()
    transcript = transcriptOf(id)
    reported = reportedOf(transcript)
    stepIndex = 0
    turns = 0
    createConversation()
    // agy 1.5.21's per-process --log-file after a zero-history rewind.
    // A child/foreign stream deliberately does not prove this root.
    const stream = process.env.FAKE_AGY_REWIND_FORK === 'foreign' ? randomUUID() : id
    nativeLog(
      [
        'Starting new conversation (agent=false)',
        `Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)`,
        `Starting conversation update stream for ${stream}`,
        `Sending user message to conversation ${id} (items=1, media=0)`,
        '',
      ].join('\n'),
    )
  }
  if (text === '/skills' || text === '/skills reload') {
    if (text.endsWith(' reload')) {
      reloads++
      loadConfiguration()
    }
    process.stdout.write(`\r\nSkills: ${Object.keys(configuration.skills).join(', ')}\r\n${promptFrame()}`)
    await status('idle')
    return
  }
  if (text === '/exit') {
    child?.kill()
    process.exit(0)
  }
  if (text === '/clear') {
    // As agy 1.5.20 live: /clear starts a new conversation in the same process,
    // and its next status line names it.
    id = randomUUID()
    transcript = transcriptOf(id)
    reported = reportedOf(transcript)
    stepIndex = 0
    turns = 0
    userSteps.length = 0
    createConversation()
    if (!fs.existsSync(state('fake-defer-clear-id'))) await status('idle')
    process.stdout.write(`\r\nStarted a new conversation (${id})\r\n${promptFrame()}`)
    return
  }
  if (text === '/rewind') {
    // The native picker renders selection controls in the alternate screen. A nonzero rewind is
    // journaled at selection; the transcript later appends at that step.
    picker = { choice: userSteps.length }
    process.stdout.write(
      `\x1b[?1049h\r\nRewind Conversation\r\n${userSteps.map((s) => `  ${s.text}`).join('\r\n')}\r\n> (current)\r\n  [${userSteps.length + 1}-${userSteps.length + 1} of ${userSteps.length + 1} items]\r\n`,
    )
    return
  }
  if (text === '/help') {
    // A command whose output leaves agy's footer line as it was: the renderer
    // repaints nothing there (FAKE: its text even names key hints).
    process.stdout.write('\r\nShortcuts: ↑/↓ Navigate history · esc to cancel a turn\r\n')
    return
  }
  if (text === '/compact' && !userSteps.length) {
    // As agy 1.5.20 live (02.12): no turn, no step, only its line.
    // FAKE_AGY_REFUSAL_IN_PLACE: the whole screen is repainted with the line at
    // the same place, so a second refusal looks exactly like the first one.
    if (process.env.FAKE_AGY_REFUSAL_IN_PLACE) {
      process.stdout.write(`\x1b[2J\x1b[HNothing to compact yet.\r\n${promptFrame()}`)
      return
    }
    process.stdout.write(
      `\r\n${process.env.FAKE_AGY_PROMPT_REFUSAL ? '› ' : ''}Nothing to compact yet.\r\n${process.env.FAKE_AGY_LONG_REFUSAL ? 'footer '.repeat(500) : ''}${promptFrame()}`,
    )
    return
  }
  if (text === '/auth') {
    // Сначала ссылка в консоли (худший порядок для Bridge), затем состояние.
    process.stdout.write('\r\nSign in on another device: https://accounts.google.com/fake-bridge-login\r\nPaste code: ')
    await status('authenticating')
    return
  }
  if (text === '/auth-stuck') {
    // Only the state, no sign-in link: a token refresh that never ends.
    await status('authenticating')
    process.stdout.write('fake-auth-stuck\r\n')
    return
  }
  if (text.startsWith('/login ')) {
    fs.writeFileSync(credentials, JSON.stringify({ refresh_token: text.slice(7) }), { mode: 0o600 })
    process.stdout.write('\r\nsigned-in\r\n' + promptFrame())
    return
  }
  if (text.startsWith('/effort ')) {
    // agy ≥ 1.1.5: `/effort <level>` switches the model's effort variant in place.
    const next = variant(model, text.slice(8).trim())
    if (next) {
      model = next
      fs.writeFileSync(state('fake-model.txt'), model)
    }
    process.stdout.write(`\r\n${next ? `Effort set: ${model}` : 'Effort not available'}\r\n${promptFrame()}`)
    return
  }
  if (text === '/whoami') {
    process.stdout.write(`\r\n${signedIn() ? 'signed-in' : 'signed-out'}\r\n${promptFrame()}`)
    return
  }
  if (text === '/relay-down') {
    // Хуки дальше идут в закрытый порт: Bridge недоступен.
    process.env.BRIDGE_AGY_HOOK_BASE = 'http://127.0.0.1:1/api/hooks/down'
    process.stdout.write('\r\n' + promptFrame())
    return
  }
  if (text === '/child') {
    child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true })
    fs.writeFileSync(state('fake-child.pid'), String(child.pid))
    process.stdout.write('fake-child-started\n')
    return
  }
  // This turn's tools: those of servers already loaded when it starts; the
  // first turn starts loading the rest without waiting for them.
  const tools = new Set(declared)
  // agy 1.5.24 lists the server's other tools by name and lets the model call
  // them with call_mcp_tool {ServerName, ToolName, Arguments} (probe 06.12).
  const onDemand = new Set([...listed].filter((name) => !declared.has(name)))
  connect().catch(() => {})
  await hook('PreInvocation', { invocationNum: 1, initialNumSteps: stepIndex, lastUserInput: text })
  // agy's footer during a turn (live 02.12); its prompt's comes back at the end.
  process.stdout.write('\r\nesc to cancel\r\n')
  ranTurn = true
  turns++
  // As agy 1.5.21 live: under --mode plan each request is its /plan slash command.
  // The request's metadata names the command a Slash Command, as agy's does.
  const plan = args[args.indexOf('--mode') + 1] === 'plan' && args.includes('--mode')
  const request = plan ? `/plan ${text}` : text
  const metadata = plan
    ? '\n<ADDITIONAL_METADATA>\n/plan is a [Slash Command]:\n<PLAN>Plan carefully.</PLAN>\n</ADDITIONAL_METADATA>'
    : ''
  userSteps.push({ index: stepIndex, text })
  step('USER_INPUT', 'USER_EXPLICIT', { content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>${metadata}` })
  if (text === '/compact') {
    if (process.env.FAKE_AGY_REFUSAL_REPAINT) {
      process.stdout.write(`\x1b[2J\x1b[HNothing to compact yet.\r\n${promptFrame()}`)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    // As agy 1.5.20 live (02.12): the same conversation, its request row, then a
    // compaction step with the summary it continues from.
    step('CHECKPOINT', 'SYSTEM', {
      content: '# Resuming from a compaction\n\nFake summary of the conversation.',
      // CHECKPOINT has usage but no model in agy 1.5.20's native journal.
      input_tokens: 3616,
      cache_read_tokens: 21378,
      output_tokens: 635,
    })
    await status('idle')
    await hook('Stop', { executionNum: 1, terminationReason: 'completed', fullyIdle: true })
    process.stdout.write(`\r\nturn-end ${text}\r\n${promptFrame()}`)
    return
  }
  if (text.startsWith('fail')) {
    // Synthetic fault: the error hook arrives, but the CLI leaves its busy
    // surface until a resize requests a complete editor repaint. No API call.
    if (process.env.FAKE_AGY_ERROR_RETAINED_BUSY) {
      process.stdout.write('\x1b[H\x1b[2J' + promptFrame().replace('? for shortcuts ', 'esc to cancel '))
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    // docs/hooks: a system error ends the turn with terminationReason ERROR and `error`.
    step('ERROR_MESSAGE', 'SYSTEM', { status: 'ERROR', error: 'RESOURCE_EXHAUSTED (429): fake quota exceeded' })
    await status('error')
    await hook('Stop', {
      executionNum: 1,
      terminationReason: 'ERROR',
      error: 'RESOURCE_EXHAUSTED (429): fake quota exceeded',
      fullyIdle: true,
    })
    if (!process.env.FAKE_AGY_ERROR_RETAINED_BUSY)
      process.stdout.write(`\r\nError: fake quota exceeded\r\n${promptFrame()}`)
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
    // FAKE_AGY_CANCEL=screen: as agy 1.5.20 live (02.12), only its own line and
    // the prompt, no Stop hook.
    if (process.env.FAKE_AGY_CANCEL === 'screen') {
      process.stdout.write('\r\n  ⎿ Interrupted · What should Antigravity CLI do instead?\r\n' + promptFrame())
      return
    }
    await hook('Stop', { executionNum: 1, terminationReason: 'USER_CANCELED', fullyIdle: true })
    process.stdout.write('\r\nInterrupted\r\n' + promptFrame())
    return
  }
  // The model's own text may quote agy's interrupt line: the turn goes on.
  if (text === 'say-interrupted')
    process.stdout.write('\r\n  ⎿ Interrupted · What should Antigravity CLI do instead?\r\n')
  const wanted = text === 'tool client' ? 'ClientLookup' : text === 'tool write' ? 'Write' : 'Read'
  if (text.startsWith('tool ') && !tools.has(wanted) && !onDemand.has(wanted)) {
    // The model has no declaration for the tool: it answers without calling it.
    respond({ content: `No Bridge MCP tools are available: ${text}` })
  } else if (text.startsWith('tool ') || text === 'native') {
    const tool = wanted
    const input =
      tool === 'Write'
        ? { file_path: 'written.txt', content: 'fake write' }
        : { file_path: text.endsWith('deny') ? 'denied.txt' : 'allowed.txt' }
    // run_command is native, mcp_<server>_<tool> is a declared MCP tool.
    const lazy = text !== 'native' && !tools.has(tool)
    const [name, args] =
      text === 'native'
        ? ['run_command', { CommandLine: 'ls' }]
        : lazy
          ? ['call_mcp_tool', { ServerName: 'bridge', ToolName: tool, Arguments: input }]
          : [`mcp_bridge_${tool}`, input]
    // The hook gets the arguments as a JSON object, the transcript JSON-encodes each value.
    const callId = `call-${stepIndex}`
    const permission = await hook('PreToolUse', {
      toolCall: { name, args, id: callId },
      stepIdx: stepIndex,
    })
    const actual = { ...args, ...permission.overwrite }
    const encoded = Object.fromEntries(Object.entries(actual).map(([key, value]) => [key, JSON.stringify(value)]))
    if (['auto_approve', 'allow'].includes(permission.decision)) {
      respond({ tool_calls: [{ name, args: encoded }] })
      if (!listed.has(tool)) throw new Error(`Gateway did not list ${tool}`)
      const result = await rpc('tools/call', { name: tool, arguments: lazy ? actual.Arguments : actual })
      const post = await hook('PostToolUse', {
        toolCall: { name, args: actual, id: callId },
        result: result.result,
        stepIdx: stepIndex,
      })
      step('MCP_TOOL', 'MODEL', { content: post.overwriteResult ?? JSON.stringify(result.result ?? result.error) })
      const next = await hook('PreInvocation', { invocationNum: 2, lastUserInput: text })
      if (next.injectSteps?.length) respond({ content: JSON.stringify(next.injectSteps) })
    } else {
      respond({ tool_calls: [{ name, args: encoded }] })
      step('RUN_COMMAND', 'MODEL', { status: 'CANCELED', error: 'Native tool denied by Bridge hook' })
    }
  }
  if (text === 'fake picture')
    await (await import('./fake-image.mjs')).antigravityImage(hook, respond, step, state, stepIndex)
  const skill = text.startsWith('/') ? configuration.skills[text.slice(1).split(' ')[0]] : undefined
  const agent = text.startsWith('agent ') ? configuration.agents[text.slice(6)] : undefined
  // agy's invoke_subagent declares {Subagents: [{TypeName, Role, Prompt}]}.
  const subagents = [{ TypeName: text.slice(6), Role: 'Code Reviewer', Prompt: 'Review the change' }]
  const delegation = agent
    ? await hook('PreToolUse', {
        toolCall: { id: `call-${stepIndex}`, name: 'invoke_subagent', args: { Subagents: subagents } },
      })
    : undefined
  if (delegation?.decision === 'auto_approve') {
    respond({ tool_calls: [{ name: 'invoke_subagent', args: { Subagents: JSON.stringify(subagents) } }] })
    step('INVOKE_SUBAGENT', 'MODEL', { content: `Subagent report: ${agent.body}` })
  }
  if (text === 'fixture child idle') {
    const conversationId = randomUUID()
    const toolCall = {
      id: 'idle-call',
      name: 'invoke_subagent',
      args: { TypeName: 'reader', Role: 'Reader', Prompt: 'Check' },
    }
    const response = await hook('PreToolUse', { toolCall })
    if (response.decision !== 'deny') {
      const result = 'Created the following subagent:\n' + JSON.stringify({ conversationId })
      await hook('PostToolUse', { toolCall, result })
      for (const fullyIdle of [false, true, true]) {
        await hook('Stop', { conversationId, fullyIdle, terminationReason: 'completed' })
      }
    }
  }
  if (text === 'child turn') {
    const childId = randomUUID()
    await hook('PreInvocation', { conversationId: childId, lastUserInput: 'child task' })
    await hook('Stop', { conversationId: childId, fullyIdle: true, terminationReason: 'completed' })
    await hook('Status', { conversationId: childId, agent_state: 'idle' })
    fs.writeFileSync(state('fake-child.pending'), '')
    while (!fs.existsSync(state('fake-child.release'))) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  respond({
    content: agent
      ? delegation?.decision === 'auto_approve'
        ? `Invoked agent: ${agent.body}`
        : 'Configured agent denied'
      : skill
        ? `Invoked skill: ${skill.body}`
        : `Fake response: ${text}`,
  })
  if (process.env.FAKE_AGY_TITLE === '1') {
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(path.join(app, 'conversation_summaries.db'))
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL)',
      )
      db.prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?)').run(id, `Conversation ${text}`)
    } finally {
      db.close()
    }
  }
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
  running = false
  // The turn is over, its last Stop hook is still on the way to Bridge.
  if (text === 'late Stop') {
    fs.writeFileSync(state('fake-late-stop.pending'), '')
    while (!fs.existsSync(state('fake-late-stop.release'))) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  for (;;) {
    const answer = await hook('Stop', { executionNum: loops + 1, terminationReason: 'completed', fullyIdle: true })
    if (!['continue', 'deny', 'block'].includes(answer?.decision) || ++loops >= 3) break
  }
  fs.writeFileSync(state('fake-stop-loops'), String(loops))
  // The editor is drawn with what stands in it.
  process.stdout.write(`\r\nturn-end ${text}\r\n${promptFrame()}${composerText(line)}`)
}
let line = ''
let cursor = 0
const input = composerInput()
process.stdin.setEncoding('utf8')
let queue = Promise.resolve()
/** Lines entered and not yet run, oldest first. */
const pendingLines = []
/** The conversation's user messages (/rewind picks one), and the open picker. */
const userSteps = []
let picker = null
let busy = false
// A turn runs, until its last Stop hook.
let running = false
let canceled = false
let exitArmedAt = 0
function enter() {
  const text = line
  line = ''
  cursor = 0
  if (!text) return
  // agy's own queue: a line entered during a turn waits for it.
  pendingLines.push(text)
  if (busy) fs.appendFileSync(state('fake-native-queue.txt'), `${text}\n`)
  queue = queue
    .then(async () => {
      const next = pendingLines.shift()
      if (next === undefined) return
      running = true
      await turn(next)
      running = false
    })
    .catch((error) => {
      process.stderr.write(`Fake agy failed: ${error.message}\n`)
      process.exit(1)
    })
}
process.stdin.on('data', (chunk) => {
  // Протокол терминала содержит ESC/BEL: это не пользовательский текст.
  /* eslint-disable no-control-regex */
  const data = chunk.replace(/\x1b\]7501;[^\x07]*(?:\x07|\x1b\\)/g, '')
  /* eslint-enable no-control-regex */
  if (picker) {
    picker.choice = Math.max(0, picker.choice - data.split('\x1b[A').length + 1)
    if (data === '\x1b') {
      picker = null
      process.stdout.write(`\x1b[?1049l\r\n${promptFrame()}`)
    } else if (data.includes('\r') && process.env.FAKE_AGY_REWIND_CURRENT && picker.choice === userSteps.length) {
      // Selecting current returns to input without a native rewind record.
      picker = null
      process.stdout.write(`\x1b[?1049l\r\n${promptFrame()}`)
    } else if (data.includes('\r') && picker.choice < userSteps.length) {
      const chosen = userSteps[picker.choice]
      userSteps.splice(picker.choice)
      stepIndex = chosen.index
      forkAfterRewind = !!process.env.FAKE_AGY_REWIND_FORK && chosen.index === 0
      if (process.env.FAKE_AGY_REWIND_REWRITE) rewriteFrom = chosen.index
      nativeLog(
        forkAfterRewind
          ? `Stopping conversation stream\nStream goroutine exited for ${id}, sending completion signal\n`
          : `Rewinding conversation ${id} to step ${stepIndex} (conversationOnly=false)\n` +
              `Reverted conversation ${id} to step ${stepIndex}, reverted URIs:\n` +
              `Starting conversation update stream for ${id}\n`,
      )
      line = chosen.text
      cursor = line.length
      picker = null
      fs.appendFileSync(state('fake-rewound.txt'), `${chosen.index}\n`)
      // Native 1.5.20 omits the empty-prompt shortcut hint after selection.
      const prompt = process.env.FAKE_AGY_FILLED_PROMPT ? promptFrame().replace('? for shortcuts ', '') : promptFrame()
      process.stdout.write(`\x1b[?1049l\r\n${prompt}${composerText(line)}`)
    }
    return
  }
  for (const char of data) {
    if (panel) {
      if (char !== '\x1b') continue
      // Live 01.12: an Esc while the panel still loads cancels that load step
      // and the panel stays; once the server row shows, Esc exits it.
      // FAKE_AGY_MCP_PANEL: `silent` loads nothing (Esc exits), `norow` lists
      // the tools but shows no loaded row (Esc exits), `stuck` never exits.
      fs.appendFileSync(state('fake-mcp-esc.txt'), 'escape\n')
      if (panelMode === 'stuck' || (!mcpReady && panelMode !== 'silent')) continue
      panel = false
      process.stdout.write(`\r\n${promptFrame()}`)
      continue
    }
    const edit = input(char, line, cursor)
    if (!edit) continue
    if (typeof edit !== 'string') {
      line = edit.line
      cursor = edit.cursor
      if (edit.echo) process.stdout.write(edit.echo)
      continue
    }
    // Alt+M sends the composer into the running turn; here it runs right after it.
    // What agy does with the key and no turn is not known: the worst case, nothing.
    if (edit === '\x1bm') {
      if (!running || !line) continue
      fs.appendFileSync(state('fake-steered.txt'), `${line}\n`)
      enter()
      continue
    }
    if ((char === '\r' || char === '\n') && line === '/mcp') {
      // Like agy's /mcp: loads the configured servers now, no model turn.
      line = ''
      cursor = 0
      panel = true
      panelMode = openPanelMode()
      fs.appendFileSync(state('fake-mcp-panel.txt'), 'opened\n')
      process.stdout.write('\r\nMCP Servers\r\n')
      process.stdout.write('  bridge initializing... esc to cancel\r\n')
      if (panelMode === 'silent') continue
      connect()
        // agy renders the loaded server row a moment after its tools/list.
        .then(() => new Promise((resolve) => setTimeout(resolve, 150)))
        .then(() => {
          mcpReady = true
          process.stdout.write(
            panelMode === 'norow' ? '  bridge  error\r\n' : '  ✓ bridge  Tools: Read\r\nKeyboard: esc Exit\r\n',
          )
        })
        .catch(() => process.stdout.write('  bridge failed\r\n'))
      continue
    }
    if (char === '\x03') {
      // docs/cli/reference: Ctrl+C interrupts a running turn; with nothing
      // running, a second press exits the CLI.
      if (busy) {
        canceled = true
        // As agy 1.5.20 live (02.12): the messages queued during the turn go
        // back into the input line and stay there, unsent.
        if (pendingLines.length) {
          line = pendingLines.splice(0).join(' ')
          cursor = line.length
          fs.appendFileSync(state('fake-returned-input.txt'), `${line}\n`)
        }
        continue
      }
      if (Date.now() - exitArmedAt < 2000) {
        child?.kill()
        process.exit(130)
      }
      exitArmedAt = Date.now()
      process.stdout.write('\r\nPress Ctrl+C again to exit\r\n' + promptFrame())
      continue
    }
    if (char === '\r' || char === '\n') {
      enter()
    } else if (char === '\x15') {
      line = ''
      cursor = 0
    } else if (char === '\x01') cursor = 0
    else if (char === '\x05') cursor = line.length
    else if (char === '\x7f') {
      if (cursor > 0) {
        line = line.slice(0, cursor - 1) + line.slice(cursor)
        cursor--
      }
    } else {
      line = line.slice(0, cursor) + char + line.slice(cursor)
      cursor += char.length
    }
  }
})
// A resize repaints the whole screen, its footer line last (as agy's renderer).
process.stdout.on('resize', () => {
  fs.appendFileSync(state('fake-resized.txt'), 'resize\n')
  if (picker)
    process.stdout.write(
      `\r\nRewind Conversation\r\n> (current)\r\n  [${userSteps.length + 1}-${userSteps.length + 1} of ${userSteps.length + 1} items]\r\n`,
    )
  else if (panel) process.stdout.write('\r\nKeyboard: ↑/↓ Navigate  enter Actions  esc Exit\r\n')
  else if (busy) process.stdout.write('\r\nesc to cancel\r\n')
  else process.stdout.write(`\r\n${promptFrame()}${composerText(line)}`)
})
process.on('SIGTERM', () => {
  if (holdSignals) return
  child?.kill()
  process.exit(0)
})
process.on('exit', () => child?.kill())
