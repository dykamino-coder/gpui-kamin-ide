import { listen, shutdown, state } from './session-test-server.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'
import { Client as SessionClient, type Frame } from '../../../test-support/session-client'
import { stopRecordedRelays } from '../../../test-support/fake-relays'

// The administrator enabled Antigravity (it is off by default).
vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))

// A reconnect can deliver a receipt to a different socket in the same test.
// Count only the first receipt. Existing assertions still check read/commit.
const awaitingReceipt = new Map<string, number>()
const firstReceiptMs: number[] = []

class Client extends SessionClient {
  readonly hookCalls: Frame[] = []
  hookResponse?: (frame: Frame) => Record<string, unknown> | Promise<Record<string, unknown>>
  mcpResponse?: (frame: Frame) => Promise<void>

  static override async open(port: number) {
    return new Client(await this.connect(port), 20_000)
  }

  override send(frame: Frame) {
    if (process.env.BRIDGE_LOAD_RUN && frame.type === 'session:submitText' && frame.submissionId) {
      awaitingReceipt.set(frame.submissionId, performance.now())
    }
    super.send(frame)
  }

  protected override respond(frame: Frame) {
    if (process.env.BRIDGE_LOAD_RUN && frame.type === 'session:submission') {
      const start = awaitingReceipt.get(frame.id)
      if (start !== undefined) {
        firstReceiptMs.push(Math.round(performance.now() - start))
        awaitingReceipt.delete(frame.id)
      }
    }
    if (frame.type === 'mcp:call') {
      void Promise.resolve(this.mcpResponse?.(frame)).then(() => super.respond(frame))
      return
    }
    if (frame.type === 'hook:execute') {
      this.hookCalls.push(frame)
      const deny = frame.command === 'user-deny'
      const result = this.hookResponse?.(frame) ?? {
        exitCode: 0,
        outcome: 'success',
        stderr: '',
        durationMs: 1,
        stdout: JSON.stringify({
          hookSpecificOutput: deny
            ? { permissionDecision: 'deny', permissionDecisionReason: 'User policy' }
            : frame.command === 'project-update'
              ? { updatedInput: { file_path: 'rewritten.txt' } }
              : {},
        }),
      }
      void Promise.resolve(result).then((result) =>
        this.send({
          type: 'hook:response',
          requestId: frame.requestId,
          result,
        }),
      )
    }
  }
}

let port = 0
let server: import('node:http').Server

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(state.home, 'antigravity-home'))
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
  // The shared account is signed in (invented token content).
  const token = path.join(state.home, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
  ;({ server, port } = await listen(async (app) => {
    app.route('/', (await import('../sync/routes')).createSyncRoutes())
  }))
}, 30_000)

async function finishChats() {
  await (await import('../../../test-support/end-sessions')).endTestSessions()
  await stopRecordedRelays(state.home)
}
afterEach(async () => {
  await finishChats()
  await Client.closeAll()
  if (process.env.BRIDGE_LOAD_RUN) {
    console.log(JSON.stringify({ firstReceiptMs, missingReceipts: awaitingReceipt.size }))
    firstReceiptMs.length = 0
    awaitingReceipt.clear()
  }
}, 30_000)
afterAll(async () => {
  try {
    await shutdown(server)
  } finally {
    vi.unstubAllEnvs()
  }
}, 30_000)

interface Chat {
  client: Client
  sessionId: string
  /** The chat's settings directory, where the fake records what reached it. */
  dir: string
}

/** One chat for one test. It ends and the test's environment is restored
 *  whatever the test does, so a failure does not spill into the next test. */
async function withChat(
  create: Record<string, unknown>,
  run: (chat: Chat) => Promise<void>,
  env: Record<string, string> = {},
): Promise<void> {
  Object.assign(process.env, env)
  const { getSession } = await import('./session-core')
  const client = await Client.open(port)
  try {
    client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, engine: 'antigravity', ...create })
    const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
    expect(created).toMatchObject({ type: 'session:created', engine: 'antigravity' })
    await run({ client, sessionId: created.sessionId, dir: getSession(created.sessionId)!.settingsDir })
  } finally {
    await finishChats()
    client.close()
    for (const key of Object.keys(env)) delete process.env[key]
  }
}

export function transcriptFile(conversation: string) {
  return path.join(
    state.home,
    'antigravity-home',
    '.gemini',
    'antigravity-cli',
    'brain',
    conversation,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  )
}

/** The requests agy stored, in its transcript's order (USER_INPUT steps). */
async function storedRequests(sessionId: string): Promise<string[]> {
  const { getSession } = await import('./session-core')
  const conversation = getSession(sessionId)?.cliConversationId
  if (!conversation) return []
  const file = transcriptFile(conversation)
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((step) => step.type === 'USER_INPUT')
    .map((step) => /<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(step.content)?.[1] ?? '')
}

const receipt =
  (id: string, extra: (f: Frame) => boolean = () => true) =>
  (f: Frame) =>
    f.type === 'session:submission' && f.id === id && extra(f)

const hookSettings = (command: string, extra = {}) =>
  JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command, ...extra }] }],
    },
  })
const plugin = (hooks = {}) => ({
  id: 'checks@local',
  name: 'checks',
  sourceRoot: '/client/checks',
  manifest: { name: 'checks' },
  hooks,
  skills: { 'plugin-skill/SKILL.md': 'PLUGIN_SKILL' },
  rules: { 'plugin.md': 'PLUGIN_RULE' },
  agents: { 'helper.md': '---\nname: helper\ndescription: helper\n---\nPLUGIN_AGENT' },
  commands: { 'check.md': 'PLUGIN_COMMAND' },
})
const success = (output = {}) => ({
  exitCode: 0,
  outcome: 'success',
  stderr: '',
  durationMs: 1,
  stdout: JSON.stringify(output),
})
const upload = async (token: string, kind: string, data: Record<string, unknown>) => {
  const hash = createHash('sha256').update(token).digest('hex').slice(0, 16)
  const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/${kind}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
  const body = await response.json()
  expect(response.status).toBe(200)
  expect(body).toMatchObject({ ok: true })
  return body
}
const chat = async (cwd: string, token = 'tok-a') => {
  const hash = createHash('sha256').update(token).digest('hex').slice(0, 16)
  const { getProjectSyncDir } = await import('../sync/storage')
  if (!fs.existsSync(path.join(getProjectSyncDir(hash, cwd), '_projectPath.txt')))
    await upload(token, 'project', { projectPath: cwd, plugins: {} })
  const client = await Client.open(port)
  client.send({
    type: 'session:create',
    token,
    protocolVersion: 1,
    codexHookProtocol: 1,
    cwd,
    engine: 'antigravity',
    model: 'fake-google-model',
  })
  const created = await client.next((f) => f.type === 'session:created' || f.type === 'session:error')
  expect(created.type).toBe('session:created')
  await client.next((f) => f.type === 'session:conversation-id')
  const { getSession } = await import('./session-core')
  const { engineModeChangeBlocker } = await import('./permission-modes')
  const session = getSession(created.sessionId)!
  await expect.poll(() => engineModeChangeBlocker(session, 'plan'), { timeout: 20_000 }).toBeUndefined()
  const loaded = () => JSON.parse(fs.readFileSync(path.join(session.settingsDir, 'fake-configuration.json'), 'utf8'))
  const send = async (data: string) => {
    const from = client.frames.length
    const submissionId = `test-${Date.now()}`
    client.send({ type: 'session:submitText', data, submissionId })
    await client.next((f) => f.type === 'session:submission' && f.id === submissionId, 20_000, from)
    const busy = await client.next((f) => f.type === 'session:activity' && f.isWorking, 20_000, from)
    await client.next((f) => f.type === 'session:activity' && !f.isWorking, 20_000, client.frames.indexOf(busy) + 1)
    // Stop can publish idle before the CLI has finished writing its prompt.
    await client.output(`turn-end ${data}`, from)
  }
  const close = () => {
    client.send({ type: 'session:end' })
    client.close()
  }
  return { client, session, loaded, send, close }
}

export { Client, port, withChat, storedRequests, receipt, hookSettings, plugin, success, upload, chat }
