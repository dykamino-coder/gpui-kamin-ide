// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'

const bridge = vi.hoisted(() => ({
  getVersion: vi.fn(() => '1.0.187'),
  getMcpServers: vi.fn(),
  getConfig: vi.fn(async () => ({ serverUrl: 'ws://bridge.test/ws', token: 'fixture-token' })),
  hooksListPendingPluginApprovals: vi.fn(async () => [] as unknown[]),
  reviewed: (_pluginId: string) => {},
  onPluginHooksReviewed: (listener: (pluginId: string) => void) => { bridge.reviewed = listener; return () => {} },
}))
const server = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../lib/server-fetch', () => ({ serverFetch: server.fetch }))
vi.mock('../../../lib/engine-icon', () => ({ engineName: (id: string) => ({ claude: 'Claude', codex: 'ChatGPT' })[id] ?? id }))

const { CompatibilityPanel } = await import('./CompatibilityPanel')
const { tabs, activeTabId } = await import('../../../signals/tabs')
const root = document.createElement('div')

const report: CompatibilityReport = {
  scope: { kind: 'project', cwd: 'C:\\work\\shop' },
  plugins: [
    {
      id: 'kit@market',
      name: 'kit',
      version: '2.1.0',
      notCarried: ['apps: ChatGPT app connectors have no Bridge equivalent'],
      skills: ['deploy'],
      hooks: [
        {
          event: 'PostToolBatch',
          summary: 'node batch.mjs',
          engines: { claude: { runs: true, newChatsOnly: true }, codex: { runs: false, reason: 'ChatGPT has no tool batch event' } },
        },
      ],
      agents: [
        {
          name: 'kit:reader',
          engines: {
            claude: { runs: true, notCarried: [] },
            codex: {
              runs: true,
              notCarried: ['maxTurns (ChatGPT roles have no turn limit)'],
              limit: { allow: ['Read', 'Grep'], deny: [] },
            },
          },
        },
      ],
    },
  ],
  versions: {
    server: '6.3.264',
    engines: {
      claude: { available: true, version: '2.1.336', reason: null },
      codex: { available: false, version: null, reason: 'not installed' },
    },
  },
}

async function show(done: () => boolean): Promise<void> {
  await act(async () => { render(<CompatibilityPanel />, root) })
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    expect(done()).toBe(true)
  })
}

afterEach(() => {
  act(() => render(null, root))
  tabs.value = []
  activeTabId.value = null
  server.fetch.mockReset()
  bridge.getMcpServers.mockReset()
})

it('shows each plugin per engine with the reasons, its MCP servers on this host and the versions', async () => {
  tabs.value = [{ id: 't1', cwd: 'C:\\work\\shop' } as never]
  activeTabId.value = 't1'
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: report })
  bridge.getMcpServers.mockResolvedValue([
    { id: 'm1', name: 'kit-tracker', pluginName: 'kit', pluginServerName: 'tracker', status: 'error', error: 'spawn ENOENT', tools: [] },
    { id: 'm3', name: 'kit-cached', pluginName: 'kit', pluginServerName: 'cached', status: 'disconnected', onDemand: true, tools: ['a', 'b'] },
    { id: 'm4', name: 'kit-off', pluginName: 'kit', pluginServerName: 'off', status: 'disconnected', tools: [] },
    { id: 'm2', name: 'other', pluginName: 'elsewhere', status: 'connected', tools: ['a'] },
  ])
  await show(() => !!root.querySelector('[data-plugin]'))

  // The chat's folder is asked for, so its project plugins count, and the view says whose they are.
  expect(server.fetch.mock.calls[0]![2]).toMatch(/^\/api\/sync\/[0-9a-f]{16}\/compatibility\?cwd=C%3A%5Cwork%5Cshop$/)
  expect(root.querySelector('[data-testid="compat-scope"]')!.textContent).toContain('Plugins of the project work/shop')
  const versions = root.querySelector('[data-testid="compat-versions"]')!.textContent!
  expect(versions).toContain('Client 1.0.187')
  expect(versions).toContain('Server 6.3.264')
  expect(versions).toContain('Claude 2.1.336')
  expect(versions).toContain('ChatGPT unavailable')

  const card = root.querySelector('[data-plugin="kit@market"]')!
  expect(card.textContent).toContain('v2.1.0')
  expect(card.textContent).toContain('Not carried to any engine: apps: ChatGPT app connectors')
  expect(card.textContent).toContain('deploy')
  expect(card.querySelector('[data-state="not-run"]')!.textContent).toContain('ChatGPT has no tool batch event')
  expect(card.querySelector('[data-state="runs"]')!.textContent).toContain('Applies to new chats')
  expect(card.textContent!.match(/Applies to new chats/g)).toHaveLength(1)
  // A server held for its first call is not a server that failed to start.
  expect(card.querySelector('[data-state="on-demand"]')!.textContent).toBe('Starts on first tool call · 2 tools')
  expect(card.querySelector('[data-state="disconnected"]')!.textContent).toBe('Not started')
  const partial = card.querySelector('[data-state="partial"]')!.textContent!
  expect(partial).toContain('Tools: Read, Grep')
  expect(partial).toContain('Without maxTurns')
  // Only this plugin's MCP server, with its stage and reason.
  expect(card.textContent).toContain('tracker')
  expect(card.textContent).not.toContain('other')
  expect(card.querySelector('[data-state="error"]')!.textContent).toContain('spawn ENOENT')
})

it('says why there is no report: an older server, or no server', async () => {
  server.fetch.mockResolvedValue({ ok: false, status: 404, error: 'Not Found' })
  bridge.getMcpServers.mockResolvedValue([])
  await show(() => root.textContent!.includes('Not Found'))
  expect(root.querySelector('[role="alert"]')!.textContent).toContain('Retry')
  // No chat open: the view says it shows the user's plugins only.
  expect(root.querySelector('[data-testid="compat-scope"]')!.textContent).toContain('No chat folder is open')
  expect(root.textContent).toContain('Not Found')

  act(() => render(null, root))
  bridge.getConfig.mockResolvedValueOnce({ serverUrl: '', token: '' })
  await show(() => root.textContent!.includes('Connect to a Bridge server'))
  expect(root.textContent).toContain('Connect to a Bridge server')
})

it('shows the empty state when nothing is synced', async () => {
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: { ...report, scope: { kind: 'user' }, plugins: [] } })
  bridge.getMcpServers.mockResolvedValue([])
  await show(() => root.textContent!.includes('No plugins are synced'))
})

it('marks hooks that wait for approval in every engine column, with one Approve per plugin', async () => {
  const { requestedHookApproval } = await import('../hooks/hook-approval-queue')
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: report })
  bridge.getMcpServers.mockResolvedValue([])
  bridge.hooksListPendingPluginApprovals.mockResolvedValueOnce([
    {
      pluginId: 'kit@market',
      hooks: [
        { event: 'PostToolUse', matcher: 'Bash', handler: { type: 'command', command: 'node count.mjs' }, hash: 'h1' },
        { event: 'Stop', handler: { type: 'command', command: 'node done.mjs' }, hash: 'h2' },
      ],
      approvedHashes: ['h2'],
    },
  ])
  await show(() => !!root.querySelector('[data-hook-waiting]'))
  const card = root.querySelector('[data-plugin="kit@market"]')!
  // Only the hook not yet approved waits; it says so on each engine instead of Runs/Does not run.
  const waiting = card.querySelectorAll('[data-hook-waiting]')
  expect(waiting).toHaveLength(1)
  expect(waiting[0]!.textContent).toContain('PostToolUse · Bash')
  expect(waiting[0]!.textContent).toContain('node count.mjs')
  expect(waiting[0]!.textContent!.match(/Waiting for your approval/g)).toHaveLength(2)
  expect([...waiting[0]!.querySelectorAll('[data-state]')].map(cell => cell.getAttribute('data-state'))).toEqual(['awaiting-approval', 'awaiting-approval'])
  expect(card.querySelector('[data-testid="hooks-awaiting"]')!.textContent).toContain('1 hook waits for your approval')
  const approve = card.querySelector<HTMLButtonElement>('[data-testid="hooks-awaiting"] button')!
  act(() => approve.click())
  expect(requestedHookApproval.value).toEqual({ pluginId: 'kit@market' })
  requestedHookApproval.value = null
})
it('shows the approved hook without Reload, and never an older report over a newer one', async () => {
  const withHook = (event: string) => ({ ok: true, status: 200, data: { ...report, plugins: [{ ...report.plugins[0]!, hooks: [{ ...report.plugins[0]!.hooks[0]!, event }] }] } })
  server.fetch.mockResolvedValueOnce({ ok: true, status: 200, data: { ...report, plugins: [{ ...report.plugins[0]!, hooks: [] }] } })
  bridge.getMcpServers.mockResolvedValue([])
  bridge.hooksListPendingPluginApprovals.mockResolvedValueOnce([
    { pluginId: 'kit@market', hooks: [{ event: 'Stop', handler: { type: 'command', command: 'node done.mjs' }, hash: 'h1' }], approvedHashes: [] },
  ])
  await show(() => !!root.querySelector('[data-hook-waiting]'))

  // Saved on the host: nothing waits. The server gets the hook a moment later, and the event comes again.
  let slow!: (answer: unknown) => void
  server.fetch.mockReturnValueOnce(new Promise(resolve => { slow = resolve })).mockResolvedValueOnce(withHook('Stop'))
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  bridge.reviewed('kit@market')
  await settle()
  expect(root.querySelector('[data-hook-waiting]')).not.toBeNull() // not "no hooks" in between
  bridge.reviewed('kit@market')
  await settle()
  expect(root.querySelector('[data-hook-waiting]')).toBeNull()
  expect(root.querySelector('[data-plugin="kit@market"]')!.textContent).toContain('Stop')
  slow(withHook('SessionStart'))
  await settle()
  expect(root.querySelector('[data-plugin="kit@market"]')!.textContent).not.toContain('SessionStart')
})
it('reads the report again when its page is shown after a missed event', async () => {
  const page = (shown: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: { ...report, plugins: [] } })
  bridge.getMcpServers.mockResolvedValue([])
  await show(() => root.textContent!.includes('No plugins are synced'))
  page(false)
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: report })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(root.querySelector('[data-plugin]')).toBeNull()
  page(true)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(root.querySelector('[data-plugin="kit@market"]')).not.toBeNull()
})
it('goes from waiting for the read straight to the result when its page is shown', async () => {
  const page = (shown: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  const waits = { pluginId: 'kit@market', hooks: [{ event: 'Stop', handler: { type: 'command', command: 'node done.mjs' }, hash: 'h1' }], approvedHashes: [] }
  const kit = report.plugins[0]!
  server.fetch.mockResolvedValue({ ok: true, status: 200, data: { ...report, plugins: [{ ...kit, hooks: [] }] } })
  bridge.getMcpServers.mockResolvedValue([])
  bridge.hooksListPendingPluginApprovals.mockResolvedValueOnce([waits])
  await show(() => !!root.querySelector('[data-hook-waiting]'))

  page(false)
  await settle()
  expect(root.querySelector('[data-plugin]')).toBeNull() // what the first frame after showing has
  // Approved in the chat. The host answers first, the server later.
  let answer!: (value: unknown) => void
  server.fetch.mockReturnValue(new Promise(resolve => { answer = resolve }))
  const cards: string[] = []
  const observer = new MutationObserver(() => {
    const card = root.querySelector('[data-plugin]')
    if (card) cards.push(card.querySelector('[data-hook-waiting]') ? 'waiting' : card.querySelector('[data-state="runs"]') ? 'runs' : 'no hooks')
  })
  observer.observe(root, { childList: true, subtree: true, characterData: true })
  page(true)
  await settle()
  expect(root.querySelector('[data-plugin]')).toBeNull()
  answer({ ok: true, status: 200, data: { ...report, plugins: [{ ...kit, agents: [] }] } })
  await settle()
  observer.disconnect()
  expect(new Set(cards)).toEqual(new Set(['runs']))
  expect(bridge.hooksListPendingPluginApprovals).toHaveBeenLastCalledWith({ uploaded: true })
})