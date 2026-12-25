#!/usr/bin/env node
// Fake `codex` CLI for Bridge tests (the codex twin of fake-claude.mjs).
//
// Speaks the subset of the codex-cli 0.160.1 app-server protocol Bridge uses,
// with no network and no real account:
//   codex debug models --bundled   → a two-model catalog
//   codex app-server [-c k=v …]    → newline-delimited JSON-RPC on stdio
//
// State lives under $CODEX_HOME/fake-state (account + threads), so a restarted
// fake (or a restarted Bridge) resumes threads like the real binary does.
// Selected with BRIDGE_CODEX_BIN=<this file>.
//
// Turn input commands (everything else is echoed back as "echo: <text>"):
//   /fake-mcp <Tool> <json-args>  call the thread's Bridge MCP endpoint (real HTTP + Bearer)
//   /fake-slow                    stream until interrupted
//   /fake-fail <message>          fail the turn with <message>
//   /fake-reroute <model>         emit model/rerouted, then echo
//   /fake-crash                   start the turn, then the app-server process dies
//   /fake-hang                    start the turn, then stay silent until interrupted
//   /fake-busy [ms]               like a tool that runs: messages steered into the turn wait in memory
//                                 for its end (after ms), and an interrupt drops them.
//                                 Steering in "fixture crash" ends the app-server process
//   /fake-recall <word>           answer with the lines naming <word> of what the thread knows:
//                                 developer instructions, its earlier inputs and answers, and the
//                                 rest of this message (how a model 'remembers' a conversation)
//
// Knobs: FAKE_CODEX_LOGGED_IN=1 (start signed in), FAKE_CODEX_LOGIN_DELAY_MS,
// FAKE_CODEX_LOGIN_FAIL=<error>, FAKE_CODEX_INIT_FAIL=<error> (stderr + exit 2),
// FAKE_CODEX_START_DELAY_MS (app-server answers nothing for that long),
// FAKE_CODEX_THREAD_START_FAIL=<error> (thread/start answers with that error),
// FAKE_CODEX_THREAD_WRITER_BUSY=1 (thread/resume of a stored thread answers
// codex's "already has an active writer", as while the Codex terminal has it),
// FAKE_CODEX_RESUME_FAIL=<error> (thread/resume of a stored thread fails with it),
// FAKE_CODEX_NO_INJECT=1 (no thread/inject_items, like an app-server before 0.170),
// FAKE_CODEX_CONFIG_EFFORT=<level> (the effort its config sets, like
// model_reasoning_effort; unset: the model's default `medium`). The model and
// FAKE_CODEX_UNREPORTED_EFFORT=<level> (like a real app-server: thread/start and\n// thread/resume answer reasoningEffort: null, and a turn without effort runs on\n// this hidden level). The model and\n// effort fields of every thread/turn request go to $CODEX_HOME/fake-state/rpc.jsonl,
// so tests check what the protocol carried.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'
import { commandHandlers } from './fake-codex-commands.mjs'
import { forkHandlers } from './fake-codex-fork.mjs'

const args = process.argv.slice(2)
// `codex --version` (the server's availability probe) needs no CODEX_HOME.
if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.160.1-fake\n')
  process.exit(0)
}
const home = process.env.CODEX_HOME
if (!home) {
  process.stderr.write('fake-codex: CODEX_HOME is required\n')
  process.exit(2)
}
const stateDir = path.join(home, 'fake-state')
const threadsDir = path.join(stateDir, 'threads')
fs.mkdirSync(threadsDir, { recursive: true })
const accountFile = path.join(stateDir, 'account.json')

const DEFAULT_EFFORT = 'medium'
/** What thread/start and thread/resume report as the thread's effort. */
const reportedEffort = (t) => (process.env.FAKE_CODEX_UNREPORTED_EFFORT ? null : (t.effort ?? DEFAULT_EFFORT))
const MODELS = [
  { slug: 'gpt-fake', display_name: 'GPT Fake', description: 'Fake default model', is_default: true },
  { slug: 'gpt-fake-mini', display_name: 'GPT Fake Mini', description: 'Fake small model', is_default: false },
]

if (args[0] === 'debug' && args[1] === 'models') {
  process.stdout.write(
    'WARNING: fake catalog\n' +
      JSON.stringify({
        models: MODELS.map((m) => ({
          slug: m.slug,
          display_name: m.display_name,
          apply_patch_tool_type: 'freeform',
          shell_type: 'unified_exec',
          experimental_supported_tools: [],
          multi_agent_version: null,
        })),
      }),
  )
  process.exit(0)
}
if (args[0] !== 'app-server') {
  process.stderr.write(`fake-codex: unsupported command ${args.join(' ')}\n`)
  process.exit(2)
}
// The lockdown arrives as -c overrides; keep them for tests to inspect.
const overrides = []
for (let i = 1; i < args.length; i++) if (args[i] === '-c') overrides.push(args[++i])
fs.writeFileSync(path.join(stateDir, 'last-overrides.json'), JSON.stringify(overrides))
if (process.env.FAKE_CODEX_INIT_FAIL) {
  process.stderr.write(`${process.env.FAKE_CODEX_INIT_FAIL}\n`)
  process.exit(2)
}
if (process.env.FAKE_CODEX_LOGGED_IN === '1' && !fs.existsSync(accountFile)) {
  fs.writeFileSync(accountFile, JSON.stringify({ email: 'fake@example.test', planType: 'plus' }))
}

const send = (msg) => process.stdout.write(JSON.stringify({ ...msg, emittedAtMs: Date.now() }) + '\n')
const notify = (method, params) => send({ method, params })
const readAccount = () => {
  try {
    return JSON.parse(fs.readFileSync(accountFile, 'utf8'))
  } catch {
    return null
  }
}
const threadFile = (id) => path.join(threadsDir, `${id}.json`)
const rolloutFile = (id) => path.join(threadsDir, `${id}.jsonl`)
const loadThread = (id) => {
  try {
    return JSON.parse(fs.readFileSync(threadFile(id), 'utf8'))
  } catch {
    return null
  }
}
const saveThread = (t) => fs.writeFileSync(threadFile(t.id), JSON.stringify({ ...t, live: undefined }))
const threads = new Map() // id → { id, model, mcp, turns, active, live }
let pendingLogin = null

function mcpFromConfig(config) {
  const bridge = config?.mcp_servers?.bridge
  return bridge ? { url: bridge.url, headers: bridge.http_headers ?? {} } : null
}

class RpcError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const handlers = {
  initialize: () => ({ userAgent: 'fake-codex/0.160.1', codexHome: home, platformFamily: 'unix', platformOs: 'linux' }),
  'account/rateLimits/read': () => ({
    rateLimits: { limitId: 'codex', secondary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: null } },
  }),
  'account/read': () => {
    const a = readAccount()
    return {
      account: a ? { type: 'chatgpt', email: a.email, planType: a.planType } : null,
      requiresOpenaiAuth: true,
      workspaceRouting: null,
    }
  },
  'account/login/start': (p) => {
    if (p?.type !== 'chatgptDeviceCode') throw new RpcError(-32602, 'fake supports chatgptDeviceCode only')
    const loginId = randomUUID()
    pendingLogin = loginId
    const delay = Number(process.env.FAKE_CODEX_LOGIN_DELAY_MS ?? 50)
    setTimeout(() => {
      if (pendingLogin !== loginId) return
      pendingLogin = null
      const failure = process.env.FAKE_CODEX_LOGIN_FAIL
      if (!failure) fs.writeFileSync(accountFile, JSON.stringify({ email: 'fake@example.test', planType: 'plus' }))
      notify('account/login/completed', {
        loginId,
        success: !failure,
        error: failure || null,
        onboardingEntrypoint: null,
      })
      if (!failure) notify('account/updated', { authMode: 'chatgpt', planType: 'plus' })
    }, delay)
    return {
      type: 'chatgptDeviceCode',
      loginId,
      verificationUrl: 'https://auth.example.test/codex/device',
      userCode: 'FAKE-1234',
    }
  },
  'account/login/cancel': (p) => {
    if (pendingLogin === p?.loginId) pendingLogin = null
    return { status: 'canceled' }
  },
  'account/logout': () => {
    fs.rmSync(accountFile, { force: true })
    notify('account/updated', { authMode: null, planType: null })
    return {}
  },
  'collaborationMode/list': () => ({ data: [{ mode: 'default' }, { mode: 'plan' }] }),
  'model/list': () => ({
    data: MODELS.map((m) => ({
      id: m.slug,
      model: m.slug,
      upgrade: null,
      upgradeInfo: null,
      availabilityNux: null,
      displayName: m.display_name,
      description: m.description,
      modelSpecialty: null,
      hidden: false,
      supportedReasoningEfforts: [
        { reasoningEffort: 'low', description: 'low' },
        { reasoningEffort: 'medium', description: 'medium' },
        { reasoningEffort: 'high', description: 'high' },
        ...(m.is_default && !process.env.FAKE_CODEX_EXTENDED_DEFAULT_EFFORTS
          ? []
          : ['xhigh', 'max', 'ultra'].map((reasoningEffort) => ({ reasoningEffort, description: reasoningEffort }))),
      ],
      // FAKE_CODEX_NO_DEFAULT_EFFORT=1: a catalog that names no default level.
      defaultReasoningEffort: process.env.FAKE_CODEX_NO_DEFAULT_EFFORT ? null : 'medium',
      inputModalities: ['text'],
      supportsPersonality: false,
      multiAgentVersion: null,
      additionalSpeedTiers: [],
      serviceTiers: [],
      defaultServiceTier: null,
      availableAccessPrograms: null,
      isDefault: m.is_default,
    })),
    nextCursor: null,
  }),
  'thread/start': async (p) => {
    if (process.env.FAKE_CODEX_THREAD_START_FAIL) throw new Error(process.env.FAKE_CODEX_THREAD_START_FAIL)
    const t = {
      id: randomUUID(),
      model: p?.model ?? 'gpt-fake',
      cwd: p?.cwd,
      mcp: mcpFromConfig(p?.config),
      instructions: p?.developerInstructions ?? '',
      turns: 0,
      // Like codex: a thread runs on its config's effort until a turn sets one.
      effort: process.env.FAKE_CODEX_UNREPORTED_EFFORT || process.env.FAKE_CODEX_CONFIG_EFFORT || DEFAULT_EFFORT,
    }
    await initializeMcp(t.mcp)
    threads.set(t.id, t)
    // codex 0.160.1 writes a thread's rollout with its first turn: a thread
    // that never ran one cannot be resumed by a later app-server.
    if (!process.env.FAKE_CODEX_ROLLOUT_ON_TURN) saveThread(t)
    queueMicrotask(() => notify('thread/started', { thread: { id: t.id } }))
    return {
      thread: { id: t.id, model: t.model, cwd: t.cwd, path: null },
      model: t.model,
      reasoningEffort: reportedEffort(t),
    }
  },
  'thread/resume': async (p) => {
    const loaded = threads.get(p?.threadId)
    const t = loaded ?? loadThread(p?.threadId)
    // codex 0.170.0 app-server thread_store_resume_read_error.
    if (!t) throw new RpcError(-32600, `no rollout found for thread id ${p?.threadId}`)
    // Test option: any other resume failure (sign-in, a transient app-server error).
    if (process.env.FAKE_CODEX_RESUME_FAIL) throw new RpcError(-32603, process.env.FAKE_CODEX_RESUME_FAIL)
    // codex 0.170.0 writer lock: another process (the Codex terminal) writes it.
    if (process.env.FAKE_CODEX_THREAD_WRITER_BUSY)
      throw new RpcError(-32600, `thread ${t.id} already has an active writer`)
    // A turn of a previous (dead) process is gone with it.
    if (!loaded) t.active = null
    // The Bearer is per Bridge session: a resume brings a new one.
    t.mcp = mcpFromConfig(p?.config) ?? t.mcp
    await initializeMcp(t.mcp)
    if (p?.model) t.model = p.model
    // Like codex: developer instructions reach the model only with a thread's
    // initial context. A thread that already ran a turn keeps what it was told.
    if (typeof p?.developerInstructions === 'string' && !t.turns) t.instructions = p.developerInstructions
    threads.set(t.id, t)
    saveThread(t)
    return {
      thread: { id: t.id, model: t.model, cwd: t.cwd, path: null },
      model: t.model,
      reasoningEffort: reportedEffort(t),
    }
  },
  'thread/read': (p) => {
    const t = threads.get(p?.threadId) ?? loadThread(p?.threadId)
    if (!t) throw new RpcError(-32600, `no rollout found for thread id ${p?.threadId}`)
    return { thread: { id: t.id, path: fs.existsSync(rolloutFile(t.id)) ? rolloutFile(t.id) : null } }
  },
  // Like codex rust-v0.170.0: history items recorded into a loaded thread
  // without a turn; they persist with it. FAKE_CODEX_NO_INJECT=1: an older
  // app-server without the method.
  ...(process.env.FAKE_CODEX_NO_INJECT
    ? {}
    : {
        'thread/inject_items': (p) => {
          const t = threads.get(p?.threadId)
          if (!t) throw new RpcError(-32600, 'thread not loaded')
          const told = (p.items ?? []).map((i) =>
            i.type === 'message'
              ? (i.content ?? []).map((c) => c.text ?? '').join('\n')
              : i.type === 'function_call'
                ? `[${i.namespace ? `${i.namespace}__` : ''}${i.name}] ${i.arguments}`
                : i.type === 'function_call_output'
                  ? Array.isArray(i.output)
                    ? i.output.map((o) => o.text ?? `[image]`).join('\n')
                    : String(i.output ?? '')
                  : '',
          )
          ;(t.inputs ??= []).push(...told)
          ;(t.injected ??= []).push(...(p.items ?? []))
          for (const item of p.items ?? []) {
            fs.appendFileSync(rolloutFile(t.id), JSON.stringify({ type: 'response_item', payload: item }) + '\n')
          }
          saveThread(t)
          return {}
        },
      }),
  'thread/unsubscribe': (p) => {
    threads.delete(p?.threadId)
    return { status: 'unsubscribed' }
  },
  'turn/start': (p) => {
    const t = threads.get(p?.threadId)
    if (!t) throw new RpcError(-32600, 'thread not loaded')
    if (t.active) throw new RpcError(-32600, 'turn already running')
    if (p.model) t.model = p.model
    // turn/start.effort applies to this turn and the later ones.
    if (p.effort) t.effort = p.effort
    // Real codex turn ids are UUIDs, unique across threads (usage rows key on them).
    t.turns++
    const turnId = randomUUID()
    t.active = {
      id: turnId,
      interrupted: false,
      effort: t.effort ?? DEFAULT_EFFORT,
      model: t.model,
      // Like codex in Plan mode: the turn proposes its plan as a `plan` item.
      plan: p.collaborationMode?.mode === 'plan',
    }
    saveThread(t)
    // Bridge's session context travels as its own input item in front of the message.
    const parts = (p.input ?? []).map((i) => i.text ?? '')
    const context = parts.filter((s) => s.startsWith('<bridge_session_context>'))
    const text = parts.filter((s) => !s.startsWith('<bridge_session_context>')).join('\n')
    // What the thread was told, for /fake-recall (a hidden context block included).
    ;(t.inputs ??= []).push(...context, text)
    saveThread(t)
    // The RPC response may precede turn/started on a real app-server.
    if (text === 'fixture delayed start') setTimeout(() => void runTurn(t, turnId, text, context), 150)
    else queueMicrotask(() => void runTurn(t, turnId, text, context))
    return { turn: { id: turnId, status: 'inProgress', error: null, items: [] } }
  },
  'turn/steer': (p) => {
    const t = threads.get(p?.threadId)
    // codex's own answers (app-server turn_processor). A test writes
    // fake-state/steer-refusal to have the next steer refused with that text.
    const refusal = path.join(stateDir, 'steer-refusal')
    if (fs.existsSync(refusal)) {
      const message = fs.readFileSync(refusal, 'utf8')
      fs.rmSync(refusal)
      throw new RpcError(-32600, message)
    }
    if (!t?.active) throw new RpcError(-32600, 'no active turn to steer')
    if (t.active.id !== p.expectedTurnId)
      throw new RpcError(-32600, `expected active turn id \`${p.expectedTurnId}\` but found \`${t.active.id}\``)
    const text = (p.input ?? []).map((i) => i.text ?? '').join('\n')
    if (text === 'fixture crash') setTimeout(() => process.exit(9), 20)
    if (t.active.steered) t.active.steered.push(text)
    else userMessage(t, t.active.id, text)
    return { turnId: t.active.id }
  },
  'turn/interrupt': (p) => {
    const t = threads.get(p?.threadId)
    if (t?.active && t.active.id === p.turnId) t.active.interrupted = true
    return {}
  },
  // Context compaction runs as its own turn: no model answer, one
  // contextCompaction item. Counted so tests can tell it from a text turn.
  'thread/compact/start': (p) => {
    const t = threads.get(p?.threadId)
    if (!t) throw new RpcError(-32600, 'thread not loaded')
    if (t.active) throw new RpcError(-32600, 'turn already running')
    // Real codex turn ids are UUIDs, unique across threads (usage rows key on them).
    t.turns++
    const turnId = randomUUID()
    t.active = { id: turnId, interrupted: false, effort: null, model: t.model }
    t.compactions = (t.compactions ?? 0) + 1
    saveThread(t)
    queueMicrotask(() => {
      notify('turn/started', { threadId: t.id, turn: { id: turnId, status: 'inProgress', error: null, items: [] } })
      item(t, turnId, { type: 'contextCompaction', id: `compact-${t.compactions}` })
      t.active = null
      saveThread(t)
      notify('turn/completed', {
        threadId: t.id,
        turn: { id: turnId, status: 'completed', error: null, items: [], durationMs: 1 },
      })
    })
    return {}
  },
}

Object.assign(handlers, commandHandlers({ threads, notify, item, saveThread, RpcError, stateDir }))
Object.assign(handlers, forkHandlers({ threads, loadThread, saveThread, RpcError }))

function item(t, turnId, it, started = true) {
  if (started) notify('item/started', { threadId: t.id, turnId, item: it, startedAtMs: Date.now() })
  notify('item/completed', { threadId: t.id, turnId, item: it, completedAtMs: Date.now() })
}

function userMessage(t, turnId, text, context = []) {
  const content = [...context, text].map((s) => ({ type: 'text', text: s, text_elements: [] }))
  item(t, turnId, { type: 'userMessage', id: randomUUID(), content }, false)
}

function agentMessage(t, turnId, text) {
  const id = randomUUID()
  notify('item/started', { threadId: t.id, turnId, item: { type: 'agentMessage', id, text: '' } })
  for (const chunk of text.match(text.length > 2_000 ? /.{1,4096}/gs : /.{1,6}/gs) ?? []) {
    notify('item/agentMessage/delta', { threadId: t.id, turnId, itemId: id, delta: chunk })
  }
  notify('item/completed', { threadId: t.id, turnId, item: { type: 'agentMessage', id, text } })
  if (!text.startsWith('recall:')) (t.said ??= []).push(text)
}

// Like codex: a thread starts only after its required MCP servers answer
// `initialize`, so the Bridge endpoint must exist before the thread does.
async function initializeMcp(mcp) {
  if (!mcp) return
  const res = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-codex', version: '0.160.1' },
      },
    }),
  })
  const body = await res.text()
  if (!res.ok) {
    throw new RpcError(
      -32603,
      `Fatal error: Failed to initialize session: required MCP servers failed to initialize: bridge: handshaking with MCP server failed: HTTP ${res.status}: ${body.slice(0, 200)}`,
    )
  }
  if (process.env.FAKE_CODEX_CAPTURE_INITIAL_TOOLS) {
    const list = await fetch(mcp.url, {
      method: 'POST',
      headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    if (!list.ok) throw new Error(`tools/list returned HTTP ${list.status}`)
    const { result } = await list.json()
    fs.writeFileSync(
      process.env.FAKE_CODEX_CAPTURE_INITIAL_TOOLS,
      JSON.stringify(result.tools.map((tool) => tool.name)),
    )
  }
}

async function callMcp(t, tool, argsJson) {
  if (!t.mcp) return { error: 'no Bridge MCP server configured for this thread' }
  const res = await fetch(t.mcp.url, {
    method: 'POST',
    headers: {
      ...t.mcp.headers,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: argsJson } }),
  })
  const body = await res.text()
  if (!res.ok) return { error: `MCP HTTP ${res.status}: ${body.slice(0, 200)}` }
  const json = res.headers.get('content-type')?.includes('text/event-stream')
    ? JSON.parse(
        body
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean)
          .at(-1) ?? 'null',
      )
    : JSON.parse(body)
  if (json?.error) return { error: json.error.message }
  return { result: json?.result ?? null }
}

async function runTurn(t, turnId, text, context = []) {
  const started = Date.now()
  notify('turn/started', { threadId: t.id, turn: { id: turnId, status: 'inProgress', error: null, items: [] } })
  userMessage(t, turnId, text, context)
  if (text === 'fixture child idle') {
    const threadId = t.id + '-child'
    notify('thread/started', {
      thread: { id: threadId, parentThreadId: t.id, agentRole: 'reader', agentNickname: 'Ada' },
    })
    for (const type of ['idle', 'active', 'idle', 'idle']) {
      notify('thread/status/changed', { threadId, status: { type, ...(type === 'active' ? { activeFlags: [] } : {}) } })
    }
    notify('thread/closed', { threadId })
  }
  let status = 'completed'
  let error = null
  try {
    if (text.startsWith('/fake-mcp ')) {
      const [, tool, ...rest] = text.split(' ')
      const argsJson = rest.length ? JSON.parse(rest.join(' ')) : {}
      const id = randomUUID()
      const base = { type: 'mcpToolCall', id, server: 'bridge', tool, arguments: argsJson }
      notify('item/started', {
        threadId: t.id,
        turnId,
        item: { ...base, status: 'inProgress', result: null, error: null },
      })
      const out = await callMcp(t, tool, argsJson)
      notify('item/completed', {
        threadId: t.id,
        turnId,
        item: out.error
          ? { ...base, status: 'failed', result: null, error: { message: out.error } }
          : { ...base, status: 'completed', result: out.result, error: null },
      })
      agentMessage(t, turnId, out.error ? `tool failed: ${out.error}` : 'tool done')
    } else if (text === '/fake-slow') {
      const id = randomUUID()
      notify('item/started', { threadId: t.id, turnId, item: { type: 'agentMessage', id, text: '' } })
      while (!t.active?.interrupted) {
        notify('item/agentMessage/delta', { threadId: t.id, turnId, itemId: id, delta: '.' })
        await new Promise((r) => setTimeout(r, 20))
      }
      status = 'interrupted'
    } else if (text === '/fake-crash') {
      agentMessage(t, turnId, 'about to crash')
      setTimeout(() => process.exit(9), 20)
      return
    } else if (text === '/fake-hang') {
      while (!t.active?.interrupted) await new Promise((r) => setTimeout(r, 20))
      status = 'interrupted'
    } else if (text.startsWith('/fake-busy')) {
      t.active.steered = []
      const until = Number(text.split(' ')[1]) || Infinity
      while (!t.active?.interrupted && Date.now() - started < until) await new Promise((r) => setTimeout(r, 20))
      if (t.active?.interrupted) status = 'interrupted'
      else for (const steered of t.active.steered) userMessage(t, turnId, steered)
    } else if (text.startsWith('/fake-fail')) {
      status = 'failed'
      error = {
        message: text.slice('/fake-fail'.length).trim() || 'fake failure',
        codexErrorInfo: null,
        additionalDetails: null,
      }
      notify('error', { threadId: t.id, turnId, error, willRetry: false })
    } else if (text.startsWith('/fake-recall ') || text.startsWith('recall ')) {
      const [command, ...rest] = text.split('\n')
      const word = command.slice(command.startsWith('/') ? '/fake-recall '.length : 'recall '.length).trim()
      // Its session context, everything the thread was told, its own answers.
      const known = [t.instructions ?? '', ...(t.inputs ?? []).slice(0, -1), rest.join('\n'), ...(t.said ?? [])]
      const lines = known
        .join('\n')
        .split('\n')
        .filter((l) => word && l.includes(word))
      agentMessage(t, turnId, lines.length ? `recall: ${lines.join(' | ')}` : `recall: nothing about ${word}`)
    } else if (text === '/fake-image') {
      ;(await import('./fake-image.mjs')).codexImage(notify, t.id, turnId)
    } else {
      if (text.startsWith('/fake-reroute ')) {
        const to = text.split(' ')[1]
        const change = { fromModel: t.model, toModel: to, reason: 'highRiskCyberActivity' }
        notify('model/rerouted', { threadId: t.id, turnId, ...change })
        t.model = to
      }
      agentMessage(
        t,
        turnId,
        `echo: ${text} [model=${t.active?.model ?? t.model} effort=${t.active?.effort ?? 'default'}]`,
      )
      if (t.active?.plan) item(t, turnId, { type: 'plan', id: randomUUID(), text: `# Plan\n1. ${text}` })
    }
  } catch (e) {
    status = 'failed'
    error = { message: String(e?.message ?? e), codexErrorInfo: null, additionalDetails: null }
  }
  const usage = { totalTokens: 30, inputTokens: 20, cachedInputTokens: 5, outputTokens: 10, reasoningOutputTokens: 0 }
  notify('thread/tokenUsage/updated', {
    threadId: t.id,
    turnId,
    tokenUsage: { total: usage, last: usage, modelContextWindow: 200000 },
  })
  t.active = null
  saveThread(t)
  notify('turn/completed', {
    threadId: t.id,
    turn: { id: turnId, status, error, items: [], durationMs: Date.now() - started },
  })
}

// A slow app-server start (requests wait in the stdin buffer meanwhile).
const startDelay = Number(process.env.FAKE_CODEX_START_DELAY_MS ?? 0)
if (startDelay > 0) await new Promise((r) => setTimeout(r, startDelay))
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined) return // notifications (initialized) and responses
  if (!msg.method) return
  const handler = handlers[msg.method]
  if (msg.method.startsWith('thread/') || msg.method.startsWith('turn/')) {
    const { model = null, effort = null, developerInstructions = null } = msg.params ?? {}
    const record = { method: msg.method, model, effort, instructions: developerInstructions }
    for (const key of ['sandbox', 'sandboxPolicy', 'approvalPolicy']) {
      if (msg.params?.[key] !== undefined) record[key] = msg.params[key]
    }
    if (msg.params?.collaborationMode) record.collaborationMode = msg.params.collaborationMode
    fs.appendFileSync(path.join(stateDir, 'rpc.jsonl'), JSON.stringify(record) + '\n')
  }
  if (!handler) {
    send({ id: msg.id, error: { code: -32601, message: `fake-codex: ${msg.method} not implemented` } })
    return
  }
  Promise.resolve()
    .then(() => handler(msg.params))
    .then(
      (result) => send({ id: msg.id, result }),
      (e) => send({ id: msg.id, error: { code: e.code ?? -32603, message: e.message } }),
    )
})
rl.on('close', () => process.exit(0))
