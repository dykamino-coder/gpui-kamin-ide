// Offline gate on the image-pinned Codex: the Bridge endpoint of a running
// thread changes its tool list and announces it with
// `notifications/tools/list_changed` on Bridge's own event streams
// (mcp-tool-notify.ts). Codex reaches the endpoint as three MCP clients
// (bridge-servers.ts), each with its own GET stream, and with
// `mcp_tool_list_changed` re-reads the list at the next turn: code mode's
// ALL_TOOLS then shows the new list, as Claude's and Antigravity's catalogs do.
//
// CI runs it with tool-gate.codex.test.ts (BRIDGE_CODEX_GATE=1, BRIDGE_CODEX_BIN).
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { startCodexMock } from '../../../test-support/codex-mock.mjs'
import { startTestProxy } from '../../../test-support/http-proxy.mjs'
import { closeToolNotificationStream, notifyToolListChanged, openToolNotificationStream } from '../pty/mcp-tool-notify'
import { resolveCodexCommand } from './binary'
import { buildCodexEnv, prepareCodexHome } from './codex-home'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { bridgeMcpThreadConfig, codexLockdownConfig, mergeTables, toConfigOverrides } from './config-toml'
import { buildPatchedCatalog } from './model-catalog'

const enabled = process.env.BRIDGE_CODEX_GATE === '1'
const MODEL_HOST = 'model.codex-mock.test'
const SESSION = 'session-list'
const tool = (name: string) => ({
  name,
  description: 'fixture',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
})
const LIST = "text(ALL_TOOLS.filter(t => t.name.startsWith('mcp__bridge')).map(t => t.name).sort().join(','))"
const exec = (callId: string, input = LIST) => [{ type: 'custom', name: 'exec', namespace: 'functions', callId, input }]

function outputOf(requests: Array<{ body: any }>, callId: string): string {
  for (const { body } of requests) {
    const item = (body.input ?? []).find((i: any) => i.call_id === callId && /_output$/.test(i.type))
    if (item) return typeof item.output === 'string' ? item.output : JSON.stringify(item.output)
  }
  return ''
}

it.runIf(enabled).each([
  { scenario: 'a changed tool list reaches the next code-mode turn only after the change', outage: false },
  { scenario: 'interactive tools recover after a temporary HTTP startup failure in the same thread', outage: true },
])(
  '$scenario',
  async ({ outage }) => {
    let offline = outage
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-tool-list-'))
    const home = path.join(root, 'home'),
      cwd = path.join(root, 'ws')
    const command = resolveCodexCommand()
    let mock: Awaited<ReturnType<typeof startCodexMock>> | undefined
    let proxy: Awaited<ReturnType<typeof startTestProxy>> | undefined
    let host: CodexHost | undefined
    let session: CodexAgentSession | undefined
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
      const prepared = prepareCodexHome(home, catalog)
      mock = await startCodexMock({
        mcpTools: [tool('Read'), tool('Bash'), tool('TaskList'), tool('AskUserQuestion')],
        mcpToken: 'fixture-token',
        unavailableOnInitialize: (url) => offline && url.searchParams.get('client') === 'interactive',
        // Bridge's stream registry serves the endpoint's GET, as handleMcpGet does.
        mcpStream: (req, res, url) => {
          const gone = new AbortController()
          req.on('close', () => gone.abort())
          const response = openToolNotificationStream(
            SESSION,
            () => true,
            gone.signal,
            undefined,
            url.searchParams.get('client') ?? '',
          )
          res.writeHead(response.status, Object.fromEntries(response.headers))
          Readable.fromWeb(response.body as any).pipe(res)
        },
        scripts: {
          'probe-list': [
            exec('first'),
            [{ type: 'message', text: '1' }],
            exec('same'),
            [{ type: 'message', text: '2' }],
            exec(
              'changed',
              outage ? LIST + ";text(await tools.mcp__bridge_interactive__AskUserQuestion({path:'fixture'}))" : LIST,
            ),
            [{ type: 'message', text: '3' }],
          ],
        },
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
              mock: { name: 'mock', base_url: `http://${MODEL_HOST}/v1`, wire_api: 'responses', env_key: 'MOCK_KEY' },
            },
          }),
        ),
      })
      session = await CodexAgentSession.start({
        host,
        cwd,
        model: 'gpt-6.3-astra',
        workspacePermission: 'bypassPermissions',
        threadConfig: bridgeMcpThreadConfig({ url: mock.mcpUrl(SESSION), token: 'fixture-token' }),
      })
      const turn = async (text: string) => {
        await session!.send(`probe-list ${text}`)
        await session!.waitForIdle(60_000)
      }
      const lists = () => mock!.mcpRequests.filter((r) => r.body?.method === 'tools/list').length
      await turn('one')
      if (outage) {
        const first = outputOf(mock.responsesRequests, 'first')
        expect(first).toContain('mcp__bridge__Read')
        expect(first).not.toContain('AskUserQuestion')
        offline = false
        await turn('two')
        // The retry starts in the background. The turn that triggers it may
        // have already built its tool list. Wait for the actual MCP request.
        const interactive = () => mock!.mcpRequests.filter((r) => r.query === '?client=interactive')
        await vi.waitFor(() => expect(interactive().some((r) => r.body.method === 'tools/list')).toBe(true), {
          timeout: 5000,
        })
        await turn('three')
        const recovered = outputOf(mock.responsesRequests, 'changed')
        expect(recovered).toContain('mcp__bridge_interactive__AskUserQuestion')
        expect(recovered).not.toContain('mcp__bridge__AskUserQuestion')
        expect(recovered).not.toContain('mcp__bridge_interactive__Read')
        expect(recovered).toContain('MCP-OK AskUserQuestion')
        expect(
          interactive()
            .filter((r) => r.body.method === 'tools/call')
            .map((r) => r.body.params.name),
        ).toEqual(['AskUserQuestion'])
        expect(mock.mcpRequests.every((r) => r.authorized)).toBe(true)
        return
      }
      // Each of the three clients listens on a stream of its own.
      const streams = mock.mcpRequests.filter((r) => r.body?.method === 'GET').map((r) => r.query)
      expect(new Set(streams)).toEqual(new Set(['', '?client=more', '?client=interactive']))
      const listed = lists()
      // No change: the next turn reads no list.
      await turn('two')
      expect(lists()).toBe(listed)
      mock.setMcpTools([tool('Read'), tool('Grep'), tool('TaskGet')])
      expect(notifyToolListChanged(SESSION)).toBe('sent')
      await turn('three')
      expect(lists()).toBeGreaterThan(listed)
      expect(outputOf(mock.responsesRequests, 'first')).toContain('mcp__bridge__Bash,mcp__bridge__Read')
      expect(outputOf(mock.responsesRequests, 'same')).toContain('mcp__bridge__Bash,mcp__bridge__Read')
      const changed = outputOf(mock.responsesRequests, 'changed')
      expect(changed).toContain('mcp__bridge__Grep,mcp__bridge__Read,mcp__bridge_more__TaskGet')
      expect(changed).not.toContain('mcp__bridge__Bash')
      // Streams that stay open: no client reconnected over another's stream.
      expect(mock.mcpRequests.filter((r) => r.body?.method === 'GET')).toHaveLength(3)
    } finally {
      closeToolNotificationStream(SESSION)
      await session?.stop().catch(() => undefined)
      await host?.close()
      await mock?.close()
      await proxy?.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
  180_000,
)
