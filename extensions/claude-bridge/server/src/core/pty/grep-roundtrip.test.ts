// Opt in after building ../workspace. Real HTTP/SSE → session WebSocket →
// isolated BridgeHost → filesystem and back. Only identity, statistics and
// the interactive provider are synthetic.
// BRIDGE_GREP_ACCEPTANCE=1 enables the test. BRIDGE_GREP_LARGE=1 adds 20,480 packages.
// BRIDGE_WORKSPACE_TOOLS=1 checks files, widgets and tasks. BRIDGE_WORKSPACE_SHELLS=1
// needs Bash, PowerShell and Node on PATH. For packaged parity use BRIDGE_GREP_WORKER
// and (on Windows) BRIDGE_TEST_JOBRUN pointing to the release binaries.
// BRIDGE_WORKSPACE_IO=1 checks a scratch git repository and offline HTTP fixtures.
// BRIDGE_WORKSPACE_UI=1 uses a browser host, synthetic page and native mode controller.
// BRIDGE_WORKSPACE_CATALOG=1 checks engine-specific discovery, publication and authorized reads.
// BRIDGE_WORKSPACE_LSP=1 starts a separate stdio plugin for all four LSP tools.
import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { expect, it, vi } from 'vitest'
import { buildSearchTree, removeSearchFixture } from '../../../test-support/search-tree'

// Explicit slow-storage run. 'full' crosses the original 300-second idle window.
const progress = process.env.BRIDGE_GREP_PROGRESS
const slow = progress === 'short' || progress === 'full'
const requestMs = progress === 'full' ? 340_000 : slow ? 45_000 : 8000
const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => fixture.home }, homedir: () => fixture.home }
})
vi.mock('../auth/tokens', () => ({
  resolveToken: async (token: string) =>
    token === 'synthetic-workspace-token' ? { userName: 'fixture', tokenId: 'tester' } : null,
}))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => path.join(fixture.home, 'stats'),
  getDb: async () => ({ run: async () => {}, runAndReadAll: async () => ({ getRowObjects: () => [] }) }),
}))
vi.mock('../stats/database/write-lock', () => ({ withStatsWrite: async (fn: () => Promise<unknown>) => fn() }))

it.runIf(process.env.BRIDGE_GREP_ACCEPTANCE === '1')(
  'delivers workspace tools through MCP and the shared workspace host',
  async () => {
    // Keep startup, actual tool calls and teardown separate in slow-run logs.
    // A timeout after the last call must not be reported as search latency.
    let since = performance.now()
    const phase = (name: string) => {
      const now = performance.now()
      console.log(JSON.stringify({ phase: name, elapsedMs: Math.round(now - since) }))
      since = now
    }
    const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os')
    const root = fs.mkdtempSync(path.join(tmpdir(), 'bridge-grep-'))
    const project = path.join(root, 'workspace')
    fixture.home = path.join(root, 'server')
    const tmp = path.join(root, 'tmp')
    const home = path.join(root, 'client')
    const cleanup: Array<() => void | Promise<void>> = []
    try {
      for (const dir of [project, fixture.home, tmp, home]) fs.mkdirSync(dir)
      const packages = process.env.BRIDGE_GREP_LARGE === '1' ? 512 : 8
      const search = path.join(project, 'Projects')
      await buildSearchTree(search, packages)
      const lsp = process.env.BRIDGE_WORKSPACE_LSP === '1' ? await import('../../../test-support/workspace-lsp') : null
      const trace = path.join(root, 'lsp.jsonl')
      lsp?.installLspPlugin(home, trace)
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
      vi.stubEnv('BRIDGE_FAKE_CLI_HOME', fixture.home)
      vi.stubEnv('BRIDGE_SYNC_BASE', path.join(root, 'sync'))
      vi.stubEnv('BRIDGE_LIFECYCLE_LOG_DIR', path.join(root, 'logs'))
      phase('fixture')
      const { config } = await import('../config')
      const { Hono } = await import('hono')
      const { serve } = await import('@hono/node-server')
      const { handleMcpRequest } = await import('./mcp-http-handler')
      const core = await import('./session-core')
      const auth = await import('../engine/engine-auth')
      const monitor = new auth.ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} })
      monitor.record({ loggedIn: true })
      auth.setClaudeAuthForTests(monitor)
      const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
      app.route('/', (await import('../hooks/routes')).createHooksRoutes())
      app.route('/', (await import('../sync/routes')).createSyncRoutes())
      const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
      await once(server, 'listening')
      cleanup.push(async () => {
        await core.shutdownAll()
        await new Promise((resolve) => server.close(resolve))
      })
      config.port = (server.address() as AddressInfo).port
      const origin = 'http://127.0.0.1:' + config.port
      ;(await import('./session-ws')).attachSessionWebSocket(server as never)
      ;(await import('../server/ws')).installUpgradeHandler(server as never)
      const { startRuntimeProcess } = await import('../../../../workspace/test/fixtures/runtime-process')
      const io = process.env.BRIDGE_WORKSPACE_IO === '1'
      const ui = process.env.BRIDGE_WORKSPACE_UI === '1'
      phase('server')
      const { child, ready, exited } = await startRuntimeProcess(
        project,
        tmp,
        home,
        origin.replace('http:', 'ws:'),
        cleanup,
        {
          mode: slow ? 'slow-search' : ui ? 'browser' : undefined,
          offlineFetch: io,
          searchPath: process.env.BRIDGE_GREP_WORKER,
          jobRunner: process.env.BRIDGE_TEST_JOBRUN,
        },
      )
      const login = await fetch(ready.origin + '/auth/login', {
        method: 'POST',
        headers: { Origin: ready.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'synthetic-workspace-token' }),
      })
      expect(login.ok).toBe(true)
      const socket = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', {
        headers: { Origin: ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0]! },
      })
      cleanup.push(() => socket.terminate())
      await once(socket, 'open')
      const args = [{ cwd: io ? project : '' }]
      socket.send(JSON.stringify({ kind: 'invoke', id: 1, generation: 'grep', channel: 'tab:create', args }))
      await expect.poll(() => core.sessions.size, { timeout: 8000 }).toBe(1)
      const session = [...core.sessions.values()][0]!
      const endpoint = session.mcpEndpoint ?? { id: session.id, token: session.mcpToken }
      const url = origin + '/mcp/' + endpoint.id
      async function post(method: string, params: unknown, id?: number) {
        const response = await fetch(url, {
          method: 'POST',
          signal: AbortSignal.timeout(requestMs),
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + endpoint.token,
            'MCP-Protocol-Version': '2025-11-25',
          },
          body: JSON.stringify({ jsonrpc: '2.0', method, id, params }),
        })
        expect(response.status).toBe(id === undefined ? 202 : 200)
        return response
      }
      phase('workspace')
      const input = {
        pattern: 'TRACKER_NOT_LOADED',
        path: search,
        glob: '!**/node_modules/**',
        output_mode: 'files_with_matches',
        head_limit: 20,
      }
      if (slow) {
        const { verifySearchProgress } = await import('../../../test-support/search-progress')
        await verifySearchProgress(project, input, post, progress === 'full')
        expect((await import('./session-mcp-call')).pendingMcpCalls.size).toBe(0)
        socket.close()
        child.send('shutdown')
        expect((await exited)[0]).toBe(0)
        return
      }
      const samples: number[] = []
      async function call(id: number, name: string, args: Record<string, unknown>) {
        const body = await post('tools/call', { name, arguments: args, _meta: { progressToken: id } }, id)
          .then((response) => response.text())
          .catch((cause) => {
            throw new Error(`MCP transport failed for ${name} (request ${id})`, { cause })
          })
        const events = body
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => JSON.parse(l.slice(6)))
        const reply = events.at(-1)
        expect(reply?.id).toBe(id)
        expect(reply.error).toBeUndefined()
        return reply.result
      }
      async function grep(id: number, args = input) {
        const t = performance.now()
        const result = await call(id, 'Grep', args)
        samples.push(performance.now() - t)
        return result
      }
      for (let i = 0; i < 21; i++) {
        const reply = await grep(i)
        expect(reply.isError).not.toBe(true)
        const text = reply.content[0].text
        expect(text.match(/index\.ts/g)).toHaveLength(3)
        expect(text).not.toMatch(/node_modules[\\/]package|bad\.ts|timed out/i)
      }
      expect(session.mcpLog.at(-1)?.phases?.toolMs).toBeGreaterThanOrEqual(0)
      const tools = session.mcpLog
        .filter((entry) => entry.method === 'tools/call:Grep' && entry.phases)
        .map((entry) => entry.phases!.toolMs)
      expect(tools).toHaveLength(samples.length)
      const ordered = tools.slice(1).sort((a, b) => a - b)
      const warm = samples.slice(1).sort((a, b) => a - b)
      console.log(
        JSON.stringify({
          packages: packages * 40,
          cold: samples[0],
          median: (warm[9]! + warm[10]!) / 2,
          p95: warm[18],
          max: warm.at(-1),
          toolCold: tools[0],
          toolMedian: (ordered[9]! + ordered[10]!) / 2,
          toolP95: ordered[18],
        }),
      )
      const pending = (await import('./session-mcp-call')).pendingMcpCalls
      expect(pending.size).toBe(0)
      // Hold incoming results until cancellation to reproduce a slow return
      // path without sleeping or relying on the host's filesystem speed.
      session.ws.pause()
      try {
        const waiting = await post('tools/call', { name: 'Grep', arguments: input }, 21)
        expect(pending.size).toBe(1)
        const cancelled = await post('notifications/cancelled', { requestId: 21 })
        await cancelled.text()
        expect(await waiting.text()).toContain('Interrupted by user')
        expect(pending.size).toBe(0)
      } finally {
        session.ws.resume()
      }
      const [missing, limited] = await Promise.all([
        grep(22, { ...input, pattern: 'NEVER_IN_THIS_TREE' }),
        grep(23, { ...input, head_limit: 1 }),
      ])
      expect(limited.isError).not.toBe(true)
      expect(limited.content[0].text.match(/index\.ts/g)).toHaveLength(1)
      const compact = await call(24, 'Grep', { ...input, relative_paths: true })
      const first = compact.content[0].text.split('\n')[1]
      expect(first).toMatch(/^Projects[\\/]project-\d+[\\/]nested[\\/]index\.ts$/)
      const paths = await call(25, 'Glob', { pattern: 'Projects/*/nested/index.ts', relative_paths: true })
      expect(paths.content[0].text.split('\n')).toContain(first)
      expect((await call(26, 'Read', { file_path: first })).content[0].text).toContain(input.pattern)
      expect(missing.isError).not.toBe(true)
      expect(missing.content[0].text).toMatch(/no (matches|files) found/i)
      expect(pending.size).toBe(0)
      phase('search')
      const { verifyExtraTools } = await import('../../../test-support/workspace-extra')
      await verifyExtraTools({ home, project, session, socket, post, call })
      if (process.env.BRIDGE_WORKSPACE_SHELLS === '1')
        await (await import('../../../test-support/workspace-tasks')).verifyWorkspaceTasks(url, endpoint.token)
      phase('extra-tools')
      const pid = await lsp?.verifyLsp(project, trace, call)
      if (lsp) phase('lsp')
      expect(pending.size).toBe(0)
      socket.close()
      const t0 = performance.now()
      child.send('shutdown')
      expect((await exited)[0]).toBe(0)
      const exitMs = performance.now() - t0
      console.log(JSON.stringify({ exitMs }))
      if (pid) await lsp!.assertProcessStopped(pid, 'plugin LSP')
      if (process.env.BRIDGE_WORKSPACE_SHELLS === '1') {
        expect(exitMs).toBeLessThan(5000)
      }
    } finally {
      try {
        for (const close of cleanup.reverse()) await close()
      } finally {
        vi.unstubAllEnvs()
        await removeSearchFixture(root, tmpdir())
      }
    }
  },
  slow ? requestMs + 20_000 : 30000,
)
