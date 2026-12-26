// Real-binary gate for Codex subagents (CI: BRIDGE_CODEX_GATE=1 with the
// Dockerfile's CODEX_VERSION). Every model gets the subagent runtime its catalog
// entry declares (v2: `collaboration` tools; v1: `multi_agent_v1`, nested in
// code mode or found through tool_search). For each runtime the child stays
// under Bridge's lockdown on its parent's endpoint, and the session reports it
// as the Agents panel shows Claude's: parent link, model, result and Stop.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startCodexMock } from '../../../test-support/codex-mock.mjs'
import { startTestProxy } from '../../../test-support/http-proxy.mjs'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { resolveCodexCommand } from './binary'
import { buildCodexEnv, prepareCodexHome } from './codex-home'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { CODEX_TOOL_NAMING } from './bridge-servers'
import { bridgeMcpThreadConfig, codexLockdownConfig, mergeTables, toConfigOverrides } from './config-toml'
import { followActivity } from './follow-activity'
import { buildPatchedCatalog, type ModelCatalog } from './model-catalog'
import { CodexTranscriptProjector, type CodexTranscriptEntry } from './transcript'

const enabled = process.env.BRIDGE_CODEX_GATE === '1'
const MODEL_HOST = 'model.codex-mock.test'
const FORBIDDEN = /exec_command|write_stdin|^shell$|apply_patch|view_image|update_plan/

type Mode = 'v2' | 'v1-code' | 'v1-direct'
const CASES: Array<{ key: string; model: string; mode: Mode; declared: string | undefined }> = [
  { key: 'astra', model: 'gpt-6.3-astra', mode: 'v2', declared: 'v2' },
  { key: 'luna', model: 'gpt-5.6-luna', mode: 'v1-code', declared: 'v1' },
  // No catalog version: the CLI's own default runtime (v1) decides.
  { key: 'plain', model: 'gpt-5.5', mode: 'v1-direct', declared: undefined },
]

const spawn = (mode: Mode, message: string, id: string): object[][] =>
  mode === 'v2'
    ? [
        [
          {
            type: 'call',
            namespace: 'collaboration',
            name: 'spawn_agent',
            callId: id,
            arguments: { fork_turns: 'none', task_name: message.replace(/-/g, '_'), message },
          },
        ],
      ]
    : mode === 'v1-code'
      ? [
          [
            {
              type: 'custom',
              name: 'exec',
              namespace: 'functions',
              callId: id,
              input: `await tools.multi_agent_v1__spawn_agent({ message: '${message}' })`,
            },
          ],
        ]
      : [
          [{ type: 'search', query: 'spawn agent' }],
          [{ type: 'call', namespace: 'multi_agent_v1', name: 'spawn_agent', callId: id, arguments: { message } }],
        ]

const callTool = (mode: Mode, tool: string, file: string, id: string): object[][] =>
  mode === 'v1-direct'
    ? [
        [{ type: 'search', query: `mcp__bridge_more ${tool}` }],
        [{ type: 'mcp-call', name: tool, callId: id, arguments: { path: file } }],
      ]
    : [
        [
          {
            type: 'custom',
            name: 'exec',
            namespace: 'functions',
            callId: id,
            input: `text(Object.keys(tools).sort().join(',')); await tools.${CODEX_TOOL_NAMING.name(tool)}({ path: '${file}' })`,
          },
        ],
      ]

function scripts(key: string, mode: Mode): Record<string, object[][]> {
  return {
    [`parent-${key}`]: [...spawn(mode, `child-${key}`, `spawn-${key}`), [{ type: 'message', text: 'parent done' }]],
    [`stop-${key}`]: [...spawn(mode, `held-${key}`, `spawn-held-${key}`), [{ type: 'message', text: 'waiting' }]],
    // A v2 child may spawn its own child; v1 keeps the CLI's depth limit of one.
    [`child-${key}`]: [
      ...(mode === 'v2' ? spawn(mode, `grand-${key}`, `spawn-grand-${key}`) : []),
      ...callTool(mode, 'Read', `${key}.txt`, `read-${key}`),
      [{ type: 'message', text: `done-${key}` }],
    ],
    [`grand-${key}`]: [[{ type: 'message', text: `grand-done-${key}` }]],
    [`held-${key}`]: [...callTool(mode, 'Hold', `${key}.hold`, `hold-${key}`), [{ type: 'message', text: 'never' }]],
  }
}

interface Run {
  rows: CodexTranscriptEntry[]
  children: Map<string, AgentEvent[]>
}

async function until(check: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const finished = (events: AgentEvent[] | undefined) => !!events?.some((e) => e.kind === 'turn.completed')

describe.runIf(enabled)('codex subagents on every runtime (real codex binary, offline mocks)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-codex-subagents-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'ws')
  let mock: Awaited<ReturnType<typeof startCodexMock>>
  let proxy: Awaited<ReturnType<typeof startTestProxy>>
  let host: CodexHost
  let catalog: ModelCatalog
  const sessions: CodexAgentSession[] = []

  beforeAll(async () => {
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    const command = resolveCodexCommand()
    catalog = await buildPatchedCatalog(async (args) => {
      const run = promisify(execFile)(command.command, [...command.args, ...args], {
        env: buildCodexEnv({ home }),
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      })
      return (await run).stdout
    })
    const prepared = prepareCodexHome(home, catalog)
    const tool = (name: string) => ({
      name,
      description: 'fixture',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    })
    mock = await startCodexMock({
      mcpTools: [tool('Read'), tool('Hold')],
      holdTools: ['Hold'],
      scripts: Object.assign({}, ...CASES.map((c) => scripts(c.key, c.mode))),
    })
    proxy = await startTestProxy({ hosts: { [MODEL_HOST]: `127.0.0.1:${mock.port}` } })
    const provider = { name: 'mock', base_url: `http://${MODEL_HOST}/v1`, wire_api: 'responses', env_key: 'MOCK_KEY' }
    host = await CodexHost.start({
      command,
      cwd,
      env: buildCodexEnv({
        home,
        injectProxy: (env) => {
          env.HTTP_PROXY = proxy.url
          env.HTTPS_PROXY = proxy.url
        },
        extra: { MOCK_KEY: 'fixture' },
      }),
      configOverrides: toConfigOverrides(
        mergeTables(codexLockdownConfig({ catalogPath: prepared.catalogPath }), {
          model_provider: 'mock',
          model_providers: { mock: provider },
        }),
      ),
      // Raw protocol capture for refreshing fixtures (sanitize before committing).
      onTrace: process.env.BRIDGE_CODEX_TRACE
        ? (direction, message) =>
            fs.appendFileSync(process.env.BRIDGE_CODEX_TRACE!, JSON.stringify({ direction, message }) + '\n')
        : undefined,
    })
  }, 120_000)

  afterAll(async () => {
    await Promise.all(sessions.map((session) => session.stop()))
    await host?.close()
    await mock?.close()
    await proxy?.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  async function start(key: string, model: string): Promise<{ session: CodexAgentSession; run: Run }> {
    const session = await CodexAgentSession.start({
      host,
      cwd,
      model,
      workspacePermission: 'bypassPermissions',
      threadConfig: bridgeMcpThreadConfig({ url: mock.mcpUrl(key), token: `fixture-${key}` }),
    })
    sessions.push(session)
    const run: Run = { rows: [], children: new Map() }
    const projector = new CodexTranscriptProjector()
    // The production wiring (session-codex.ts): parent rows and child streams.
    followActivity(
      session,
      (event) => run.rows.push(...projector.project(event)),
      (id, event) => run.children.set(id, [...(run.children.get(id) ?? []), event]),
    )
    return { session, run }
  }

  it('keeps each model’s declared subagent runtime in the patched catalog', () => {
    for (const c of CASES)
      expect(catalog.models.find((m) => m.slug === c.model)?.multi_agent_version ?? undefined).toBe(c.declared)
  })

  it.each(CASES)(
    '$model: a child runs on its parent’s Bridge endpoint and reports model and result',
    async (c) => {
      const { session, run } = await start(c.key, c.model)
      await session.send(`parent-${c.key}`)
      await session.waitForIdle(30_000)
      const depth = c.mode === 'v2' ? 2 : 1
      await until(() => run.children.size === depth && [...run.children.values()].every(finished), 30_000)
      const [child, grand] = [...run.children.keys()]
      const events = run.children.get(child!)!
      expect(events.find((e) => e.kind === 'session.started')).toMatchObject({ model: c.model })
      expect(events.filter((e) => e.kind === 'turn.completed')).toMatchObject([{ status: 'completed' }])
      expect(events).toContainEqual(expect.objectContaining({ kind: 'message.assistant', text: `done-${c.key}` }))
      // The parent's transcript links its Agent card to the child's thread.
      const blocks = run.rows.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : []))
      expect(blocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'tool_use', name: 'Agent' }),
          expect.objectContaining({ type: 'tool_result', asyncAgentId: child }),
        ]),
      )
      if (grand)
        expect(run.children.get(grand)).toContainEqual(
          expect.objectContaining({ kind: 'message.assistant', text: `grand-done-${c.key}` }),
        )
      // Lockdown: the child's Bridge call used the parent's endpoint and bearer only. It names the
      // child's thread, which is how Bridge holds an agent's tool limit (pty/codex-tool-limit.ts).
      const calls = mock.mcpRequests.filter((r) => r.body?.method === 'tools/call' && r.path === `/mcp/${c.key}`)
      expect(calls).toMatchObject([
        {
          authorization: `Bearer fixture-${c.key}`,
          body: { params: { name: 'Read', arguments: { path: `${c.key}.txt` }, _meta: { threadId: child } } },
        },
      ])
      for (const request of mock.responsesRequests.filter((r) =>
        JSON.stringify(r.body.input).includes(`child-${c.key}`),
      )) {
        const names = JSON.stringify(request.body.tools ?? []) + JSON.stringify(request.body.input ?? [])
        expect(names).not.toMatch(/"name":"(exec_command|write_stdin|shell|apply_patch|view_image|update_plan)"/)
      }
      expect(FORBIDDEN.test('spawn_agent')).toBe(false)
    },
    90_000,
  )

  it.each(CASES.filter((c) => c.mode !== 'v1-code'))(
    '$model: Stop interrupts a running child and the parent records it stopped',
    async (c) => {
      const { session, run } = await start(`stop-${c.key}`, c.model)
      await session.send(`stop-${c.key}`)
      await until(
        () => mock.mcpRequests.some((r) => r.body?.params?.name === 'Hold' && r.path === `/mcp/stop-${c.key}`),
        30_000,
      )
      await session.interrupt()
      await until(() => [...run.children.values()].some(finished), 30_000)
      mock.release()
      const [events] = [...run.children.values()]
      expect(events!.filter((e) => e.kind === 'turn.completed')).toMatchObject([{ status: 'interrupted' }])
      const [child] = [...run.children.keys()]
      await until(() => run.rows.some((r) => (r as { subtype?: string }).subtype === 'task_notification'), 10_000)
      expect(run.rows.filter((r) => (r as { subtype?: string }).subtype === 'task_notification')).toMatchObject([
        { task_id: child, status: 'stopped' },
      ])
    },
    90_000,
  )
})
