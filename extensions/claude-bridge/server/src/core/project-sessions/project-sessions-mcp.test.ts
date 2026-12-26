// INC-2026-0072 through the real MCP HTTP handler: the tools are advertised,
// run on the server (never forwarded to the client host), take their scope from
// the authenticated session — real SESSIONS_BASE and sanitizeDirName — and leave
// a content-free access record in the lifecycle journal.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { computeProjectSlug } from '../conversation/native-paths'
import { Hono } from 'hono'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import { sanitizeDirName } from '../pty/session-paths'
import { checkEngineNeighbours, checkProjectCalls } from './project-calls.test-support'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ sessions: new Map<string, unknown>(), sendMcpCall: vi.fn() }))
vi.mock('../pty/session-manager', () => ({
  getSession: (id: string) => mocks.sessions.get(id),
  getAllSessions: () => [...mocks.sessions.values()],
  sendMcpCall: mocks.sendMcpCall,
}))
vi.mock('../pty/session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('../pty/session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => home, getDb: async () => db }))
let instance: DuckDBInstance
let db: DuckDBConnection

async function remember(id: string, token: string, cwd: string) {
  await db.run('INSERT INTO session_tokens (session_id, token_id, cwd) VALUES (?, ?, ?)', [id, token, cwd])
}

const TOKEN = '6f1c2d7e-0000-4000-8000-0000000000aa'
const OTHER = '6f1c2d7e-0000-4000-8000-0000000000bb'
const CWD = 'C:\\Users\\alice\\Projects\\app'
const MINE = 'aaaaaaaa-1111-4000-8000-00000000000a'
const NEIGHBOUR = 'bbbbbbbb-1111-4000-8000-00000000000b'
const FOREIGN = 'ffffffff-1111-4000-8000-00000000000f'

let home = ''
let lifecycleDir = ''
const env = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, LC: process.env.BRIDGE_LIFECYCLE_LOG_DIR }
let app: Hono

function seed(tokenId: string, sessionId: string, conversationId: string, prompt: string, cwd = CWD): string {
  const base = path.join(home, '.claude', 'bridge-sessions')
  const settingsDir = path.join(base, `${tokenId}-${sanitizeDirName(cwd)}`, sessionId)
  fs.mkdirSync(settingsDir, { recursive: true })
  const slug = computeProjectSlug(settingsDir)
  const dir = path.join(home, '.claude', 'projects', slug)
  fs.mkdirSync(dir, { recursive: true })
  const entry = { type: 'user', timestamp: '2026-10-20T10:00:00.000Z', message: { role: 'user', content: prompt } }
  fs.writeFileSync(path.join(dir, `${conversationId}.jsonl`), JSON.stringify(entry) + '\n')
  return settingsDir
}

function session(id: string, tokenId: string, settingsDir: string, conversationId: string): PtySession {
  const s = {
    id,
    tokenId,
    userName: 'alice',
    cwd: CWD,
    settingsDir,
    cliConversationId: conversationId,
    state: 'running',
    mcpToken: `mcp-${id}`,
    mcpInitialized: true,
    mcpCallCount: 0,
    mcpLastError: null,
    mcpLog: [],
    lastActivityAt: new Date(0),
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
  } as unknown as PtySession
  mocks.sessions.set(id, s)
  return s
}

async function rpc(sessionId: string, method: string, params: Record<string, unknown> = {}) {
  const res = await app.request(`/mcp/${sessionId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer mcp-${sessionId}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const raw = await res.text()
  const data = raw.includes('event: message') ? raw.split('data: ').pop()! : raw
  return JSON.parse(data) as {
    result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }
  }
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'projsess-home-'))
  lifecycleDir = path.join(home, 'lifecycle')
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.BRIDGE_LIFECYCLE_LOG_DIR = lifecycleDir
  vi.resetModules()
  instance = await DuckDBInstance.create(':memory:')
  db = await instance.connect()
  await db.run(
    'CREATE TABLE session_tokens (session_id TEXT PRIMARY KEY, token_id TEXT, cwd TEXT, deleted INTEGER DEFAULT 0)',
  )
  await remember(NEIGHBOUR, TOKEN, CWD)
  const { handleMcpRequest } = await import('../pty/mcp-http-handler')
  app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  session('s-mine', TOKEN, seed(TOKEN, 'sess-1', MINE, 'my current chat'), MINE)
  seed(TOKEN, `sess-2-${'x'.repeat(110)}`, NEIGHBOUR, 'neighbour history to restore')
  session('s-other', OTHER, seed(OTHER, 'sess-3', FOREIGN, 'other user private text'), FOREIGN)
})

afterAll(() => {
  db.disconnectSync()
  instance.closeSync()
  process.env.HOME = env.HOME
  process.env.USERPROFILE = env.USERPROFILE
  if (env.LC === undefined) delete process.env.BRIDGE_LIFECYCLE_LOG_DIR
  else process.env.BRIDGE_LIFECYCLE_LOG_DIR = env.LC
  fs.rmSync(home, { recursive: true, force: true })
})

describe('project session tools over MCP', () => {
  it('lists and reads the neighbour on the server and refuses the other token', async () => {
    const list = await rpc('s-mine', 'tools/call', { name: 'project_sessions_list', arguments: {} })
    const out = JSON.parse(list.result.content![0]!.text)
    expect(out.project).toBe(CWD)
    expect(out.conversations.map((c: { session_id: string }) => c.session_id).sort()).toEqual([MINE, NEIGHBOUR].sort())
    expect(out.conversations.find((c: { self: boolean }) => c.self).session_id).toBe(MINE)

    const read = await rpc('s-mine', 'tools/call', {
      name: 'project_session_read',
      arguments: { session_id: NEIGHBOUR },
    })
    expect(read.result.content![0]!.text).toContain('neighbour history to restore')

    const foreign = await rpc('s-mine', 'tools/call', {
      name: 'project_session_read',
      arguments: { session_id: FOREIGN },
    })
    expect(foreign.result.isError).toBe(true)
    expect(JSON.stringify(foreign)).not.toContain('other user private text')
    expect(mocks.sendMcpCall).not.toHaveBeenCalled()
  })

  it('cancels a running search by request id without returning the transcript', async () => {
    const reader = await import('./line-reader')
    const open = reader.openTranscript
    const spy = vi.spyOn(reader, 'openTranscript').mockImplementationOnce(async (file) => {
      const response = await app.request('/mcp/s-mine', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer mcp-s-mine' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }),
      })
      expect(response.status).toBe(202)
      return open(file)
    })
    try {
      const args = { name: 'project_session_search', arguments: { query: 'history', session_ids: [NEIGHBOUR] } }
      const cancelled = await rpc('s-mine', 'tools/call', args)
      expect(cancelled.result.isError).toBe(true)
      expect(cancelled.result.content![0]!.text).toMatch(/cancelled/)
      expect(spy).toHaveBeenCalledTimes(1)
      expect((await rpc('s-mine', 'tools/call', args)).result.content![0]!.text).toContain('neighbour history')
    } finally {
      spy.mockRestore()
    }
  })

  it('journals access metadata without content', async () => {
    const journal = fs.readFileSync(path.join(lifecycleDir, 'lifecycle.jsonl'), 'utf8')
    const records = journal
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r.event === 'project_session_access')
    expect(records.map((r) => [r.tool, r.outcome])).toEqual([
      ['project_sessions_list', 'ok'],
      ['project_session_read', 'ok'],
      ['project_session_read', 'not_found'],
      ['project_session_search', 'cancelled'],
      ['project_session_search', 'ok'],
    ])
    expect(records[1]).toMatchObject({ self: false, conversationRef: expect.stringMatching(/^[0-9a-f]{12}$/) })
    expect(records[1]!.bytes).toBeGreaterThan(0)
    expect(records[1]!.tokenRef).toMatch(/^[0-9a-f]{12}$/)
    expect(journal).not.toContain('neighbour history')
    expect(journal).not.toContain(NEIGHBOUR)
    expect(journal).not.toContain(TOKEN)
  })

  it.each([
    ['/work/app_one', '/work/app/one'],
    ['C:/Projects/' + 'a'.repeat(80) + '/first', 'C:/Projects/' + 'a'.repeat(80) + '/second'],
  ])('uses the full project path for live, closed and archived chats in %s', async (cwd, other) => {
    const { archiveRoot } = await import('../pty/transcript-archive')
    expect(sanitizeDirName(cwd)).toBe(sanitizeDirName(other))
    const token = cwd.startsWith('C:') ? 'long' : 'short'
    const caller = token + '-self'
    const own = token + '-neighbour'
    const peer = token + '-running'
    const closed = token + '-closed'
    const hidden = token + '-archived'
    session(caller, token, seed(token, caller, caller, 'caller', cwd), caller).cwd = cwd
    session(peer, token, seed(token, peer, peer, 'elsewhere', other), peer).cwd = other
    seed(token, own, own, 'same folder', cwd)
    seed(token, closed, closed, 'elsewhere', other)
    await remember(own, token, cwd)
    await remember(closed, token, other)
    const resumed = token + '-resumed'
    session(resumed, token, seed(token, resumed, resumed, 'elsewhere', other), resumed).cwd = cwd
    await remember(resumed, token, other)
    const archived = token + '-own-archive'
    for (const id of [archived, hidden]) {
      const project = id === archived ? cwd : other
      const prompt = id === archived ? 'archived neighbour' : 'elsewhere'
      const slug = computeProjectSlug(seed(token, id, id, prompt, project))
      const archive = path.join(archiveRoot(), id)
      fs.mkdirSync(archive, { recursive: true })
      fs.renameSync(path.join(home, '.claude', 'projects', slug, id + '.jsonl'), path.join(archive, 'transcript.jsonl'))
      fs.writeFileSync(path.join(archive, 'meta.json'), JSON.stringify({ slug }))
      await remember(id, token, project)
    }

    const call = async (name: string, args = {}) => (await rpc(caller, 'tools/call', { name, arguments: args })).result
    const list = await call('project_sessions_list', { include_archived: true })
    expect(list.isError).not.toBe(true)
    const rows = JSON.parse(list.content![0]!.text).conversations
    expect
      .soft(rows.map((row: { session_id: string }) => row.session_id).sort())
      .toEqual([caller, own, archived].sort())
    const found = await call('project_session_search', { query: 'elsewhere' })
    expect(found.isError).not.toBe(true)
    expect.soft(found.content![0]!.text).not.toContain('elsewhere')
    for (const session_id of [peer, closed, hidden, resumed]) {
      for (const operation of ['read', 'raw', 'outline', 'brief', 'subagents']) {
        const rejected = await call('project_session_' + operation, { session_id })
        expect(rejected.isError).toBe(true)
        expect(rejected.content![0]!.text).toContain('Conversation not found in this project')
      }
    }
    const read = await call('project_session_read', { session_id: own })
    expect(read.content![0]!.text).toContain('same folder')
    const restored = await call('project_session_read', { session_id: archived })
    expect(restored.content![0]!.text).toContain('archived neighbour')

    // A resumed session can carry the caller's current cwd even though
    // its journal was created in the other project. Live state cannot
    // establish ownership if the persistent lookup fails.
    await db.run('ALTER TABLE session_tokens RENAME TO unavailable_tokens')
    try {
      for (const name of ['project_sessions_list', 'project_session_read']) {
        const unavailable = await call(name, name === 'project_session_read' ? { session_id: resumed } : {})
        expect.soft(unavailable.isError).toBe(true)
        expect.soft(unavailable.content![0]!.text).toContain('temporarily unavailable')
        expect.soft(unavailable.content![0]!.text).not.toContain('elsewhere')
      }
    } finally {
      await db.run('ALTER TABLE unavailable_tokens RENAME TO session_tokens')
    }
    const retry = await call('project_session_read', { session_id: own })
    expect(retry.content![0]!.text).toContain('same folder')
  })

  it('serves all seven tools locally and isolates foreign history', async () => {
    const current = mocks.sessions.get('s-mine') as PtySession
    const dir = path.join(home, '.claude', 'projects', computeProjectSlug(current.settingsDir), MINE, 'subagents')
    await checkProjectCalls(rpc, dir, MINE, FOREIGN)
    expect(mocks.sendMcpCall).not.toHaveBeenCalled()
  })

  it('names a misspelled or missing argument instead of reporting not found', async () => {
    const misspelled = await rpc('s-mine', 'tools/call', {
      name: 'project_session_read',
      arguments: { conversation_id: NEIGHBOUR, from: 1 },
    })
    expect(misspelled.result.isError).toBe(true)
    const text = misspelled.result.content![0]!.text
    expect(text).toContain('unknown argument conversation_id, from')
    expect(text).toContain('session_id')
    expect(text).not.toContain('not found')

    const missing = await rpc('s-mine', 'tools/call', { name: 'project_session_read', arguments: {} })
    expect(missing.result.content![0]!.text).toContain('session_id is required')
  })

  it('can be switched off', async () => {
    process.env.KAMIN_PROJECT_SESSION_TOOLS = 'off'
    try {
      const names = (await rpc('s-mine', 'tools/list')).result.tools!.map((t) => t.name)
      expect(names).not.toContain('project_sessions_list')
      const call = await rpc('s-mine', 'tools/call', { name: 'project_sessions_list', arguments: {} })
      expect(JSON.stringify(call)).toContain('Unknown tool')
    } finally {
      delete process.env.KAMIN_PROJECT_SESSION_TOOLS
    }
  })

  it('tells a caller of an undeclared tool to use only tools/list, without naming one engine', async () => {
    const call = JSON.stringify(await rpc('s-mine', 'tools/call', { name: 'ListAgents', arguments: {} }))
    expect(call).toContain('Unknown tool: ListAgents')
    expect(call).toContain('Call only tools declared by tools/list')
    expect(call).not.toContain('user-tools')
  })

  it('lists, finds and reads separate conversations across all six engine pairs', async () => {
    await checkEngineNeighbours(rpc, seed, session, path.join(home, '.claude', 'projects'))
    expect(mocks.sendMcpCall).not.toHaveBeenCalled()
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s reads omitted early text and tool results through the actual MCP route without a source turn',
    async (engine) => {
      const { planSwitch } = await import('../conversation/switch-plan')
      const { commitSwitch } = await import('../conversation/switch-commit')
      const { nativeTranscriptPath } = await import('../conversation/native-paths')
      const nativeId = `11111111-2222-4333-8444-${String(['claude', 'codex', 'antigravity'].indexOf(engine)).padStart(12, '0')}`
      const settingsDir = seed(TOKEN, `bounded-source-${engine}`, nativeId, '')
      const early = `EARLY-SECRET-${engine}`
      const result = `EARLY-TOOL-RESULT-${engine}`
      const entries = [
        { type: 'user', uuid: 'early', message: { role: 'user', content: early.padEnd(2_000, '.') } },
        {
          type: 'assistant',
          uuid: 'call',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'read-early', name: 'Read', input: { file_path: '/early' } }],
          },
        },
        {
          type: 'user',
          uuid: 'result',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-early', content: result }] },
        },
        {
          type: 'assistant',
          uuid: 'latest',
          message: { role: 'assistant', content: 'Latest verbatim answer'.padEnd(2_000, '.') },
        },
      ]
      fs.writeFileSync(
        nativeTranscriptPath({ settingsDir, nativeId })!,
        entries.map((e) => JSON.stringify(e)).join('\n') + '\n',
      )
      let boundary = ''
      let delivered = ''
      const plan = (await planSwitch({
        manifest: null,
        sessionsDir: path.dirname(settingsDir),
        from: { engine: 'claude', nativeId, settingsDir, model: null },
        target: { engine, model: null },
        driver: {
          nativeCapacity: async () => ({
            windowTokens: 40_000,
            reserveTokens: 20_000,
            requestInputLimitTokens: null,
            compact: 'unsupported',
            automaticCompaction: 'unproven',
            source: 'unavailable',
          }),
          continuation: {
            budget: { tokens: 4_000, estimate: (content) => (typeof content === 'string' ? content.length : 1_000) },
            seed: async (target, items, context) => {
              fs.mkdirSync(target.settingsDir, { recursive: true })
              boundary = context.earlier ?? ''
              delivered = JSON.stringify(items)
              return { kind: 'seeded', nativeId: '22222222-3333-4444-8555-666666666666' }
            },
          },
        },
      }))!
      commitSwitch(plan)
      expect(boundary).toContain('3 earlier messages')
      expect(boundary).toContain(`session_id: "${plan.ref.id}"`)
      expect(delivered).not.toContain(early)
      expect(delivered).not.toContain(result)
      const target = session(`bounded-${engine}`, TOKEN, plan.segment.settingsDir, plan.segment.nativeId!)
      target.engine = engine
      target.conversation = plan.ref
      const read = await rpc(target.id, 'tools/call', {
        name: 'project_session_read',
        arguments: { session_id: plan.ref.id, from_index: 0, detail: 'full' },
      })
      expect(read.result.isError).not.toBe(true)
      expect(read.result.content![0]!.text).toContain(early)
      expect(read.result.content![0]!.text).toContain(result)
      expect(mocks.sendMcpCall).not.toHaveBeenCalled()
    },
  )
})
