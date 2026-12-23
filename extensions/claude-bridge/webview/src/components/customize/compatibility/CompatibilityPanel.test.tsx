// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CompatibilityAnswer, CompatibilityAsk, CompatibilityReport, CompatibilityState } from '@kamin/bridge-contracts/plugin-compatibility'

const bridge = vi.hoisted(() => ({
  getVersion: vi.fn(() => '1.0.187'),
  pluginCompatibility: vi.fn<(ask: CompatibilityAsk) => Promise<CompatibilityAnswer>>(),
  changed: () => {},
  onPluginCompatibilityChanged: (listener: () => void) => { bridge.changed = listener; return () => {} },
  onMcpServersChanged: () => () => {},
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../lib/engine-icon', () => ({ engineName: (id: string) => ({ claude: 'Claude', codex: 'ChatGPT' })[id] ?? id }))

const { CompatibilityPanel } = await import('./CompatibilityPanel')
const { tabs, activeTabId } = await import('../../../signals/tabs')

/** The host's side: what it has, or nothing current until `release`. */
let state: CompatibilityState
let version = 0
let reading: Promise<void> | null = null
let release = () => {}
const has = (next: Partial<CompatibilityState>) => { version++; state = { report: null, mcp: [], waiting: [], error: null, ...next } }
const outdated = () => { reading = new Promise(resolve => { release = () => { reading = null; resolve() } }) }
const answers = async (ask: CompatibilityAsk): Promise<CompatibilityAnswer> => {
  if (reading) { if (ask.read === 'ready') return { reading: true }; await reading }
  return ask.version === `v${version}` ? { version: `v${version}`, unchanged: true } : { version: `v${version}`, state }
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const page = (shown: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: !shown })
  document.dispatchEvent(new Event('visibilitychange'))
}
/** Every mutation of the panel, for the frames it could have drawn. */
function drawn(read: () => string): { seen: string[]; stop: () => void } {
  const seen: string[] = []
  const observer = new MutationObserver(() => seen.push(read()))
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true })
  return { seen, stop: () => observer.disconnect() }
}const root = document.createElement('div')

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
  reading = null
})
beforeEach(() => { bridge.pluginCompatibility.mockReset().mockImplementation(answers) })

it('shows each plugin per engine with the reasons, its MCP servers on this host and the versions', async () => {
  tabs.value = [{ id: 't1', cwd: 'C:\\work\\shop' } as never]
  activeTabId.value = 't1'
  has({ report, mcp: [
    { id: 'm1', name: 'kit-tracker', pluginName: 'kit', pluginServerName: 'tracker', status: 'error', error: 'spawn ENOENT', tools: [] },
    { id: 'm3', name: 'kit-cached', pluginName: 'kit', pluginServerName: 'cached', status: 'disconnected', onDemand: true, tools: ['a', 'b'] },
    { id: 'm4', name: 'kit-off', pluginName: 'kit', pluginServerName: 'off', status: 'disconnected', tools: [] },
    { id: 'm2', name: 'other', pluginName: 'elsewhere', status: 'connected', tools: ['a'] },
  ] as unknown as CompatibilityState['mcp'] })
  await show(() => !!root.querySelector('[data-plugin]'))

  // The chat's folder is asked for, so its project plugins count, and the view says whose they are.
  expect(bridge.pluginCompatibility.mock.calls[0]![0]).toMatchObject({ cwd: 'C:\\work\\shop', read: 'ready' })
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

it('says why there is no report, and reads it again on Retry', async () => {
  has({ error: 'Not Found' })
  await show(() => root.textContent!.includes('Not Found'))
  expect(root.querySelector('[role="alert"]')!.textContent).toContain('Retry')
  // No chat open: the view says it shows the user's plugins only.
  expect(root.querySelector('[data-testid="compat-scope"]')!.textContent).toContain('No chat folder is open')

  has({ report })
  act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  await settle()
  expect(bridge.pluginCompatibility).toHaveBeenLastCalledWith(expect.objectContaining({ read: 'again' }))
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.querySelector('[data-plugin]')).not.toBeNull()
})

it('shows the empty state when nothing is synced', async () => {
  has({ report: { ...report, scope: { kind: 'user' }, plugins: [] } })
  await show(() => root.textContent!.includes('No plugins are synced'))
})
it('marks hooks that wait for approval in every engine column, with one Approve per plugin', async () => {
  const { requestedHookApproval } = await import('../hooks/hook-approval-queue')
  has({ report, waiting: [
    {
      pluginId: 'kit@market',
      hooks: [
        { event: 'PostToolUse', matcher: 'Bash', handler: { type: 'command', command: 'node count.mjs' }, hash: 'h1' },
        { event: 'Stop', handler: { type: 'command', command: 'node done.mjs' }, hash: 'h2' },
      ],
      approvedHashes: ['h2'],
    },
  ] })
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

const kit = report.plugins[0]!
const waits = { pluginId: 'kit@market', hooks: [{ event: 'Stop', handler: { type: 'command', command: 'node done.mjs' }, hash: 'h1' }], approvedHashes: [] }
const before = () => has({ report: { ...report, plugins: [{ ...kit, hooks: [] }] }, waiting: [waits] })
const card = () => {
  const plugin = root.querySelector('[data-plugin]')
  return !plugin ? 'none' : plugin.querySelector('[data-hook-waiting]') ? 'waiting' : plugin.textContent!.includes('PostToolBatch') ? 'approved' : 'no hooks'
}

it('shows the approved hook without Reload when the host announces it', async () => {
  before()
  await show(() => card() === 'waiting')
  has({ report })
  const frames = drawn(card)
  bridge.changed()
  await settle()
  frames.stop()
  expect(new Set(frames.seen)).toEqual(new Set(['approved']))
})

it('never puts an older answer over a newer one', async () => {
  before()
  await show(() => card() === 'waiting')
  let slow!: (answer: CompatibilityAnswer) => void
  bridge.pluginCompatibility.mockReturnValueOnce(new Promise(resolve => { slow = resolve }))
  bridge.changed()
  has({ report })
  bridge.changed()
  await settle()
  expect(card()).toBe('approved')
  slow({ version: 'old', state: { report: { ...report, plugins: [] }, mcp: [], waiting: [], error: null } })
  await settle()
  expect(card()).toBe('approved')
})

it('changes nothing and keeps its scroll when it is shown again and nothing changed', async () => {
  before()
  await show(() => card() === 'waiting')
  const scroller = root.firstElementChild as HTMLElement
  scroller.scrollTop = 120
  const frames = drawn(card)
  page(false)
  await settle()
  page(true)
  await settle()
  frames.stop()
  expect(bridge.pluginCompatibility).toHaveBeenLastCalledWith({ cwd: undefined, version: `v${version}`, read: 'ready' })
  expect(frames.seen).toEqual([])
  expect(root.firstElementChild).toBe(scroller)
  expect(scroller.scrollTop).toBe(120)
})

it('goes straight to what changed while its page was hidden', async () => {
  before()
  await show(() => card() === 'waiting')
  page(false)
  has({ report })
  const frames = drawn(card)
  page(true)
  await settle()
  frames.stop()
  expect(new Set(frames.seen)).toEqual(new Set(['approved']))
})

it('waits, without the outdated card, while the host reads what changed', async () => {
  before()
  await show(() => card() === 'waiting')
  page(false)
  outdated()
  page(true)
  await settle()
  expect(card()).toBe('none')
  has({ report })
  const frames = drawn(card)
  release()
  await settle()
  frames.stop()
  expect(new Set(frames.seen)).toEqual(new Set(['approved']))
})

it('says that the read failed instead of showing what was read before', async () => {
  before()
  await show(() => card() === 'waiting')
  page(false)
  bridge.pluginCompatibility.mockRejectedValueOnce(new Error('the host is gone'))
  page(true)
  await settle()
  expect(card()).toBe('none')
  expect(root.querySelector('[role="alert"]')!.textContent).toContain('the host is gone')
  expect(root.querySelector('[role="alert"]')!.textContent).toContain('Retry')
})
