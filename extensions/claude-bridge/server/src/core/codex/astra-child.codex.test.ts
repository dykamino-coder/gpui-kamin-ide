// Offline compatibility probe. Only this disposable mock host opts into Astra
// collaboration. The production catalog and the default tool gate stay locked.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { startCodexMock } from '../../../test-support/codex-mock.mjs'
import { startTestProxy } from '../../../test-support/http-proxy.mjs'
import type { AgentEvent } from '../../shared/agent-events'
import { resolveCodexCommand } from './binary'
import { buildCodexEnv, prepareCodexHome } from './codex-home'
import { CodexTranscriptProjector } from './transcript'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { bridgeMcpThreadConfig, codexLockdownConfig, mergeTables, toConfigOverrides } from './config-toml'
import { buildPatchedCatalog } from './model-catalog'

const enabled = process.env.BRIDGE_CODEX_GATE === '1'
const MODEL_HOST = 'model.codex-mock.test'

const keys = ['session-a', 'session-b']
function scriptsFor(key: string) {
  return {
    [`parent-${key}`]: [
      [
        {
          type: 'call',
          namespace: 'collaboration',
          name: 'spawn_agent',
          callId: 'spawn',
          arguments: { fork_turns: 'none', task_name: 'fixture', message: `child-${key}` },
        },
      ],
      [
        {
          type: 'call',
          namespace: 'collaboration',
          name: 'wait_agent',
          callId: 'wait',
          arguments: { timeout_ms: 10000 },
        },
      ],
      [{ type: 'message', text: 'parent done' }],
    ],
    [`child-${key}`]: [
      [
        {
          type: 'custom',
          name: 'exec',
          namespace: 'functions',
          callId: `read-${key}`,
          input: `text(Object.keys(tools).sort().join(',')); await tools.mcp__bridge__Read({path:'${key}.txt'})`,
        },
      ],
      [{ type: 'message', text: `done-${key}` }],
    ],
  }
}

it.runIf(enabled)(
  'Astra child uses its own parent Bridge endpoint and reports a complete turn',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-astra-child-'))
    const home = path.join(root, 'home'),
      cwd = path.join(root, 'ws')
    const command = resolveCodexCommand()
    let mock: Awaited<ReturnType<typeof startCodexMock>> | undefined
    let proxy: Awaited<ReturnType<typeof startTestProxy>> | undefined
    let host: CodexHost | undefined
    const sessions: CodexAgentSession[] = []
    try {
      fs.mkdirSync(cwd)
      fs.mkdirSync(home)
      const catalog = await buildPatchedCatalog(
        async (args) =>
          (
            await promisify(execFile)(command.command, [...command.args, ...args], {
              env: buildCodexEnv({ home }),
              maxBuffer: 64 * 1024 * 1024,
              windowsHide: true,
            })
          ).stdout,
      )
      const model = 'gpt-6.3-astra'
      const astra = catalog.models.find((m) => m.slug === model)
      if (!astra) throw Error('Astra missing')
      const prepared = prepareCodexHome(home, catalog, 'pilot')
      expect(astra.multi_agent_version).toBe('disabled')
      expect(prepared.subagents?.('other')).toEqual({})
      mock = await startCodexMock({
        mcpTools: [
          {
            name: 'Read',
            description: 'fixture',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ],
        scripts: Object.assign({}, ...keys.map(scriptsFor), {
          'locked-control': [[{ type: 'message', text: 'locked' }]],
          'warmup-marker': [[{ type: 'message', text: 'warm' }], [{ type: 'message', text: 'warm' }]],
        }),
      })
      proxy = await startTestProxy({ hosts: { [MODEL_HOST]: '127.0.0.1:' + mock.port } })
      const url = proxy.url
      host = await CodexHost.start({
        command,
        cwd,
        env: buildCodexEnv({
          home,
          injectProxy: (env) => {
            env.HTTP_PROXY = url
            env.HTTPS_PROXY = url
          },
          extra: { MOCK_KEY: 'fixture' },
        }),
        configOverrides: toConfigOverrides(
          mergeTables(codexLockdownConfig({ catalogPath: prepared.catalogPath }), {
            model_provider: 'mock',
            model_providers: {
              mock: {
                name: 'mock',
                base_url: 'http://' + MODEL_HOST + '/v1',
                wire_api: 'responses',
                env_key: 'MOCK_KEY',
              },
            },
          }),
        ),
      })
      const shared = host
      const endpoint = mock.mcpUrl
      const options = (key: string, tokenId: string) => ({
        host: shared,
        cwd,
        model,
        workspacePermission: 'bypassPermissions' as const,
        threadConfig: mergeTables(
          bridgeMcpThreadConfig({ url: endpoint(key), token: `fixture-${key}` }),
          prepared.subagents?.(tokenId) ?? {},
        ),
      })
      const run = async (key: string) => {
        const config = options(key, 'pilot')
        const seed = await CodexAgentSession.start(config)
        sessions.push(seed)
        await seed.send('warmup-marker')
        await seed.waitForIdle(10000)
        const resumeThreadId = seed.conversationId()!
        await seed.stop()
        const session = await CodexAgentSession.start({ ...config, resumeThreadId })
        sessions.push(session)
        const events: AgentEvent[] = []
        const projector = new CodexTranscriptProjector()
        const rows: ReturnType<typeof projector.project> = []
        session.events.subscribe((e) => rows.push(...projector.project(e)))
        const children = new Set<string>()
        session.subagents.subscribe((id, event) => {
          children.add(id)
          events.push(event)
        })
        await session.send(`parent-${key}`)
        await session.waitForIdle(30000)
        expect(children.size).toBe(1)
        const [thread] = children
        expect(rows.filter((r) => r.subtype === 'task_notification')).toMatchObject([
          { task_id: thread, status: 'completed' },
        ])
        expect(rows.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : []))).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ type: 'tool_use', name: 'Agent' }),
            expect.objectContaining({ type: 'tool_result', asyncAgentId: thread }),
          ]),
        )
        expect(events.filter((e) => e.kind === 'turn.completed')).toMatchObject([{ status: 'completed' }])
        expect(events).toContainEqual(expect.objectContaining({ kind: 'message.assistant', text: `done-${key}` }))
        expect(events.filter((e) => e.kind === 'message.assistant')).toHaveLength(1)
        return thread
      }
      const locked = await CodexAgentSession.start(options('control', 'other'))
      sessions.push(locked)
      const [threads] = await Promise.all([
        Promise.all(keys.map(run)),
        locked.send('locked-control').then(() => locked.waitForIdle(10000)),
      ])
      const control = mock.responsesRequests.find((r) => JSON.stringify(r.body.input).includes('locked-control'))
      expect(control?.body.tools).toBeDefined()
      expect(JSON.stringify(control?.body.tools)).not.toContain('spawn_agent')
      expect(new Set(threads).size).toBe(keys.length)
      const allCalls = mock.mcpRequests.filter((r) => r.body?.method === 'tools/call')
      expect(allCalls).toHaveLength(keys.length)
      for (const key of keys) {
        const calls = allCalls.filter((r) => r.path === '/mcp/' + key)
        expect(calls).toMatchObject([
          {
            authorization: `Bearer fixture-${key}`,
            body: { params: { name: 'Read', arguments: { path: `${key}.txt` } } },
          },
        ])
        const output = mock.responsesRequests
          .flatMap((r) => r.body.input)
          .find((item: any) => item.call_id === `read-${key}` && item.type === 'custom_tool_call_output')
        const tools = JSON.stringify(output?.output)
        expect(tools).toContain('mcp__bridge__Read')
        expect(tools).not.toMatch(/exec_command|apply_patch|view_image|write_stdin/)
      }
    } finally {
      await Promise.all(sessions.map((session) => session.stop()))
      await host?.close()
      await mock?.close()
      await proxy?.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
  60000,
)
