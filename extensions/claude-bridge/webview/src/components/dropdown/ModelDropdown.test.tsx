import { Button } from '../ui/Button'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VNode } from 'preact'

const f = vi.hoisted(() => ({
  state: [] as unknown[],
  cursor: 0,
  bridge: {
    changeModel: vi.fn(),
    requestEngineModels: vi.fn(),
    requestCodexModels: vi.fn(),
    setDefaultEngine: vi.fn(),
    newAgentSession: vi.fn(),
    getConfig: vi.fn(),
    openExternal: vi.fn(),
  },
}))
vi.mock('preact/hooks', () => ({
  useState: (initial: unknown) => {
    const i = f.cursor++
    if (!(i in f.state)) f.state[i] = initial
    return [f.state[i], (value: unknown) => { f.state[i] = value }]
  },
  // Effects run during the render call; each test re-renders explicitly.
  useEffect: (effect: () => void) => { effect() },
  useLayoutEffect: () => {},
  useRef: () => ({ current: null }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))

import { ModelDropdown } from './ModelDropdown'
import { endEngineSwitch } from '../../signals/engine-switch'
import { EngineIcon } from '../common/EngineIcon'
import { DropdownOption } from './DropdownOption'
import { activeTabId, tabs } from '../../signals/tabs'
import {
  catalogsLoading,
  defaultEngine,
  engineAuth,
  engineCatalogs,
  engines,
  receiveAgentPreferences,
  receiveEngineModels,
  receiveLegacyModels,
  serverListsEngines,
} from '../../signals/agent'
import { KNOWN_ENGINES, type AgentEngine, type TabInfo } from '@kamin/bridge-contracts/types'

function render(): VNode<any> {
  f.cursor = 0
  return ModelDropdown() as VNode<any>
}

type Option = { icon: VNode<any>; name: string; description: string; selected: boolean; disabled?: boolean; onClick: () => void }
type Row = { icon: VNode<any>; id: string; name: string; detail: string | null; current: string | null; children: unknown }

function walk(node: unknown, visit: (v: VNode<any>) => void): void {
  if (Array.isArray(node)) return node.forEach(n => walk(n, visit))
  if (!node || typeof node !== 'object') return
  const v = node as VNode<any>
  visit(v)
  walk(v.props?.children, visit)
}

function options(node: unknown): Option[] {
  const found: Option[] = []
  walk(node, v => { if (v.type === DropdownOption) found.push(v.props) })
  return found
}

/** The first-level rows: one per engine, then the main-agent row. */
function rows(node: VNode<any>): Row[] {
  const found: Row[] = []
  walk(node.props.children, v => {
    if (typeof v.type === 'function' && (v.type as { name?: string }).name === 'SubmenuRow') found.push(v.props)
  })
  return found
}

const row = (node: VNode<any>, name: string): Row => rows(node).find(r => r.name === name)!
const mainAgent = (node: VNode<any>, name: string) => submenu(node, 'Main agent for new chats').find(o => o.name === name)!
const submenu = (node: VNode<any>, name: string): Option[] => options(row(node, name).children)

/** The one line at the top of a submenu saying what a pick there does. */
function pickNote(node: VNode<any>, name: string): string | undefined {
  const found: string[] = []
  walk(row(node, name).children, v => {
    for (const child of [v.props?.children].flat()) if (typeof child === 'string' && /^(A pick|This chat will)/.test(child)) found.push(child)
  })
  expect(found.length).toBeLessThanOrEqual(1)
  return found[0]
}

function text(node: VNode<any>): string {
  const out: string[] = []
  walk(node.props.children, v => {
    if (typeof v.props?.detail === 'string') out.push(v.props.detail)
    for (const child of [v.props?.children].flat()) if (typeof child === 'string') out.push(child)
  })
  return out.join(' | ')
}

const gpt = { id: 'gpt-5.5', model: 'gpt-5.5', displayName: 'GPT-5.5', description: 'Frontier', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }

function tab(engine: AgentEngine, model: string, extra: Record<string, unknown> = {}): void {
  tabs.value = [{ id: 't1', engine, model, ...extra } as unknown as TabInfo]
  activeTabId.value = 't1'
}

function reset(): void {
  endEngineSwitch('t1') // a switch a test started is not the next test's
  f.state = []
  for (const fn of Object.values(f.bridge)) fn.mockReset()
  engines.value = KNOWN_ENGINES
  engineCatalogs.value = {}
  catalogsLoading.value = new Set()
  receiveEngineModels({ engine: 'codex', models: [gpt] })
  defaultEngine.value = 'claude'
  engineAuth.value = null
  serverListsEngines.value = null
}

// What the server pushes in agent:preferences (live on every sign-in change).
function signedIn(claude: boolean, codex: boolean): void {
  receiveAgentPreferences({
    auth: {
      claude: { loggedIn: claude, reason: claude ? null : 'Claude is not signed in on this Bridge server.' },
      codex: { loggedIn: codex, reason: codex ? null : 'ChatGPT is not signed in on this Bridge server.' },
    },
  })
}

describe('two-level model selector built from the engine registry', () => {
  beforeEach(reset)

  it.each(KNOWN_ENGINES)('uses the $name brand in the trigger, engine, models and main-agent choices', info => {
    receiveEngineModels({ engine: info.id, models: [{ ...gpt, model: 'example', id: 'example' }] })
    tab(info.id, 'example')
    defaultEngine.value = info.id
    const node = render()
    const icons = [node.props.trigger.props.icon, row(node, info.name).icon,
      row(node, 'Main agent for new chats').icon,
      ...submenu(node, info.name).map(option => option.icon),
      submenu(node, 'Main agent for new chats').find(option => option.name === info.name)!.icon]
    for (const icon of icons) {
      expect(icon.type).toBe(EngineIcon)
      const svg = EngineIcon(icon.props)
      expect(svg.type).toBe('svg')
      expect(svg.props['data-engine-icon']).toBe(info.id)
      expect(svg.props.style.color).toBe(info.brandIcon!.color)
    }
  })

  it.each(['opus', 'sonnet'])('hides previous %s versions even on a resumed tab with an old catalog', family => {
    const old = 'claude-' + family + '-5-5'
    const current = 'claude-' + family + '-5-6'
    tab('claude', old)
    const name = family === 'opus' ? 'Opus' : 'Sonnet'
    receiveEngineModels({ engine: 'claude', models: [old, current].map(id => ({
      ...gpt, id, model: id, displayName: name + (id === old ? ' 5.5' : ' 5.6'),
    })) })
    const node = render()
    expect(submenu(node, 'Claude').map(option => option.name)).toEqual([name + ' 5.6'])
    expect(row(node, 'Claude').current).toBeNull()
  })

  it.each([
    ['opus', 'Claude Opus 5.5 (High)', 'Opus'],
    ['sonnet', 'Sonnet 5.5', 'Sonnet'],
    ['claude-opus-5-5', 'Custom model', 'Opus'],
  ])('hides a retired catalog alias %s and its saved label', (id, displayName, family) => {
    tab('claude', 'alias')
    receiveEngineModels({ engine: 'claude', models: [
      { ...gpt, id, model: 'alias', displayName },
      { ...gpt, id: 'haiku', model: 'haiku', displayName: 'Haiku 5.5' },
    ] })
    for (const live of [true, false]) {
      if (!live) engineCatalogs.value = {}
      const node = render()
      expect(node.props.trigger.props.label).toBe(family)
      expect(row(node, 'Claude').current).toBeNull()
      const choices = submenu(node, 'Claude').map(option => option.name)
      expect(choices).toContain('Haiku 5.5')
      expect(choices).not.toContain(displayName)
      expect(choices).not.toContain(family)
    }
  })

  it('has one row per registered engine and a main-agent row, in registry order', () => {
    tab('claude', 'claude-opus-5-6')
    expect(rows(render()).map(r => r.name)).toEqual([...KNOWN_ENGINES.map(info => info.name), 'Effort level', 'Main agent for new chats'])
  })

  it('follows the registry the server sends, names and order included', () => {
    receiveAgentPreferences({ engines: [{ ...KNOWN_ENGINES[1]!, name: 'GPT' }, KNOWN_ENGINES[0]!] })
    tab('claude', 'claude-opus-5-6')
    expect(rows(render()).map(r => r.name)).toEqual(['GPT', 'Claude', 'Effort level', 'Main agent for new chats'])
  })

  it('shows the chat model on its engine row and opens one submenu at a time', () => {
    tab('claude', 'claude-opus-5-6')
    const node = render()
    expect(row(node, 'Claude').current).toBe('Opus 5.6')
    expect(row(node, 'ChatGPT').current).toBeNull()
    expect(row(node, 'Main agent for new chats').current).toBe('Claude')
    ;(row(node, 'ChatGPT') as unknown as { onToggle: () => void }).onToggle()
    const opened = render()
    expect(rows(opened).filter(r => (r as unknown as { expanded: boolean }).expanded).map(r => r.name)).toEqual(['ChatGPT'])
  })

  it('asks the server for every engine list when it opens, sign-in state with the first', () => {
    tab('claude', 'claude-opus-5-6')
    render().props.onToggle()
    expect(f.bridge.requestEngineModels.mock.calls).toEqual(KNOWN_ENGINES.map((info, i) => ['t1', info.id, i === 0]))
    expect([...catalogsLoading.value]).toEqual(KNOWN_ENGINES.map(info => info.id))
  })

  it('a host that cannot ask for an engine list never shows it as loading', () => {
    const request = f.bridge.requestEngineModels
    ;(f.bridge as { requestEngineModels?: unknown }).requestEngineModels = undefined
    try {
      tab('claude', 'claude-opus-5-6')
      render().props.onToggle()
      expect([...catalogsLoading.value]).toEqual([])
    } finally {
      f.bridge.requestEngineModels = request
    }
  })

  it('loads the lists as soon as the chat connects, before the menu is opened', () => {
    engineCatalogs.value = {}
    tab('claude', 'claude-opus-5-6', { status: 'connecting' })
    render()
    expect(f.bridge.requestEngineModels).not.toHaveBeenCalled()
    tab('claude', 'claude-opus-5-6', { status: 'connected' })
    render()
    // The server's age is not known until its first agent:preferences.
    expect(f.bridge.requestEngineModels).not.toHaveBeenCalled()
    receiveAgentPreferences({ defaultEngine: 'claude', engines: [...KNOWN_ENGINES] })
    render()
    expect(f.bridge.requestEngineModels.mock.calls.map(c => c[1])).toEqual(KNOWN_ENGINES.map(info => info.id))
    // The reply is kept: later renders do not ask again until the menu opens.
    for (const info of KNOWN_ENGINES) receiveEngineModels({ engine: info.id, models: info.id === 'codex' ? [gpt] : [] })
    f.bridge.requestEngineModels.mockReset()
    expect(submenu(render(), 'ChatGPT').some(o => o.name === 'GPT-5.5')).toBe(true)
    expect(f.bridge.requestEngineModels).not.toHaveBeenCalled()
  })

  it('offers a new engine in a refused chat and keeps the history with the pick', () => {
    tab('antigravity', 'old', { status: 'error', error: 'Antigravity is not signed in on this Bridge server.' })
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    const menu = render()
    expect(row(menu, 'Antigravity').detail).toBe('Signed out')
    submenu(menu, 'ChatGPT')[0]!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'gpt-5.5', 'codex', expect.objectContaining({ entries: [] }))
    expect(f.bridge.newAgentSession).not.toHaveBeenCalled()
  })

  it('a server without the registry gets the old codex:models request only, and never engine:models', () => {
    engineCatalogs.value = {}
    // agent:preferences of a server older than engine:models: no `engines`.
    receiveAgentPreferences({ defaultEngine: 'claude' })
    tab('claude', 'claude-opus-5-6', { status: 'connected' })
    render()
    expect(f.bridge.requestCodexModels.mock.calls).toEqual([['t1']])
    render().props.onToggle()
    expect(f.bridge.requestCodexModels.mock.calls).toEqual([['t1']])
    expect(f.bridge.requestEngineModels).not.toHaveBeenCalled()
    // Its reply fills the ChatGPT group; Claude keeps the built-in list.
    receiveLegacyModels({ models: [gpt], account: { loggedIn: true } })
    const node = render()
    expect(submenu(node, 'ChatGPT').map(o => o.name)).toEqual(['GPT-5.5'])
    expect(submenu(node, 'Claude').some(o => o.name === 'Opus 5.6')).toBe(true)
    expect(text(node)).not.toContain('Loading')
    // An engine the old protocol has no list for says so instead of loading forever.
    expect(text(node)).toContain('No Antigravity models reported by the server.')
    // A signed-out account comes through the old reply too.
    receiveLegacyModels({ models: [], account: { loggedIn: false } })
    expect(row(render(), 'ChatGPT').detail).toBe('Signed out')
  })

  it('says the list is loading, then that the server reported none', () => {
    tab('claude', 'claude-opus-5-6')
    expect(text(render())).toContain('Loading Antigravity models…')
    receiveEngineModels({ engine: 'antigravity', models: [] })
    expect(text(render())).toContain('No Antigravity models reported by the server.')
  })

  it('in a Claude chat a model of another engine continues the chat there, a Claude model changes in place', () => {
    tab('claude', 'claude-opus-5-6')
    const node = render()
    expect(submenu(node, 'Claude').find(o => o.name === 'Opus 5.6')?.selected).toBe(true)
    const gptOption = submenu(node, 'ChatGPT').find(o => o.name === 'GPT-5.5')!
    // The model describes itself; what a pick does is said once per submenu.
    expect(gptOption.description).toBe('Frontier')
    expect(pickNote(node, 'ChatGPT')).toBe('This chat will continue with ChatGPT.')
    expect(pickNote(node, 'Claude')).toBeUndefined()
    gptOption.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'gpt-5.5', 'codex', expect.objectContaining({ entries: expect.any(Array) }))
    expect(f.bridge.newAgentSession).not.toHaveBeenCalled()
    endEngineSwitch('t1') // A model change is available again after the switch is refused.
    submenu(render(), 'Claude').find(o => o.name === 'Sonnet 5.6')!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'claude-sonnet-5-6', 'claude')
  })

  it('in a GPT chat the trigger shows the GPT model and a Claude pick continues the chat on Claude', () => {
    tab('codex', 'gpt-5.5')
    const node = render()
    expect(node.props.trigger.props.label).toBe('GPT-5.5')
    expect(submenu(node, 'ChatGPT').find(o => o.name === 'GPT-5.5')?.selected).toBe(true)
    const opus = submenu(node, 'Claude').find(o => o.name === 'Opus 5.6')!
    expect(opus).toMatchObject({ selected: false, description: 'Default for new sessions, 1M-token context' })
    expect(pickNote(node, 'Claude')).toBe('This chat will continue with Claude.')
    opus.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'claude-opus-5-6', 'claude', expect.objectContaining({ entries: expect.any(Array) }))
    expect(f.bridge.newAgentSession).not.toHaveBeenCalled()
  })

  it('keeps a session model its engine does not list, checked, without changing it', () => {
    tab('claude', 'claude-opus-5')
    const node = render()
    expect(node.props.trigger.props.label).toBe('claude-opus-5')
    expect(submenu(node, 'Claude')[0]).toMatchObject({ name: 'claude-opus-5', selected: true })
  })

  it('sets the main agent for new chats', () => {
    tab('claude', 'claude-opus-5-6')
    submenu(render(), 'Main agent for new chats').find(o => o.name === 'ChatGPT')!.onClick()
    expect(f.bridge.setDefaultEngine).toHaveBeenCalledWith('t1', 'codex')
    expect(defaultEngine.value).toBe('codex')
    expect(submenu(render(), 'Main agent for new chats').find(o => o.name === 'ChatGPT')?.selected).toBe(true)
  })

  it('without a tab remembers a Claude pick and opens a new chat for another engine', () => {
    tabs.value = []
    activeTabId.value = null
    const node = render()
    expect(pickNote(node, 'ChatGPT')).toBe('A pick opens a new ChatGPT chat.')
    expect(pickNote(node, 'Claude')).toBeUndefined()
    submenu(node, 'ChatGPT').find(o => o.name === 'GPT-5.5')!.onClick()
    expect(f.bridge.newAgentSession).toHaveBeenCalledWith('codex', 'gpt-5.5')
  })

  it('says why GPT chats cannot answer when ChatGPT is not signed in', () => {
    tab('claude', 'claude-opus-5-6')
    receiveEngineModels({ engine: 'codex', models: [gpt], signedOut: 'ChatGPT is not signed in.' })
    expect(row(render(), 'ChatGPT').detail).toBe('Signed out')
  })

  it('shows an engine the server cannot run as unavailable without letting it be chosen', () => {
    tab('claude', 'claude-opus-5-6')
    receiveEngineModels({ engine: 'codex', models: [], unavailable: 'codex is not installed on this Bridge server' })
    const node = render()
    const reason = 'ChatGPT is unavailable: codex is not installed on this Bridge server'
    expect(row(node, 'ChatGPT')).toMatchObject({ detail: 'Unavailable', disabledReason: reason })
    expect(submenu(node, 'Main agent for new chats').find(o => o.name === 'ChatGPT')).toMatchObject({ disabled: true, description: 'Unavailable', disabledReason: reason })
    expect(submenu(node, 'ChatGPT')).toEqual([])
  })
})

describe('model selector follows which engines the server is signed in to', () => {
  beforeEach(() => {
    reset()
    tab('claude', 'claude-opus-5-6')
  })

  const claudeModels = (node: VNode<any>) => submenu(node, 'Claude')
  const gptModel = (node: VNode<any>) => submenu(node, 'ChatGPT').find(o => o.name === 'GPT-5.5')!

  it('offers only the engines the server reports', () => {
    signedIn(true, true)
    expect(rows(render()).map(r => r.name)).toEqual(['Claude', 'ChatGPT', 'Effort level', 'Main agent for new chats'])
  })

  it('both signed in: every model and both main agents can be chosen', () => {
    signedIn(true, true)
    const node = render()
    expect(claudeModels(node).every(o => !o.disabled)).toBe(true)
    expect(gptModel(node).disabled).toBe(false)
    expect(mainAgent(node, 'ChatGPT').disabled).toBe(false)
    expect(text(node)).not.toMatch(/not signed in/)
  })

  it('only Claude signed in: GPT models and the ChatGPT main agent are inert, with the reason', () => {
    signedIn(true, false)
    const node = render()
    expect(claudeModels(node).every(o => !o.disabled)).toBe(true)
    expect(gptModel(node).disabled).toBe(true)
    expect(row(node, 'ChatGPT').detail).toBe('Signed out')
    expect(mainAgent(node, 'ChatGPT')).toMatchObject({ disabled: true, description: 'Signed out', disabledReason: 'ChatGPT is not signed in on this Bridge server.' })
    gptModel(node).onClick()
    mainAgent(render(), 'ChatGPT').onClick()
    expect(f.bridge.changeModel).not.toHaveBeenCalled()
    expect(f.bridge.setDefaultEngine).not.toHaveBeenCalled()
  })

  it('only ChatGPT signed in: Claude models and the selected main agent are inert', () => {
    signedIn(false, true)
    const node = render()
    expect(claudeModels(node).every(o => o.disabled)).toBe(true)
    expect(row(node, 'Claude').detail).toBe('Signed out')
    expect(gptModel(node).disabled).toBe(false)
    // Claude is already the main agent: it stays selected while disabled.
    expect(mainAgent(node, 'Claude')).toMatchObject({
      selected: true,
      disabled: true,
      description: 'Signed out',
      disabledReason: 'Claude is not signed in on this Bridge server.',
    })
    claudeModels(node)[1]!.onClick()
    expect(f.bridge.changeModel).not.toHaveBeenCalled()
    mainAgent(render(), 'ChatGPT').onClick()
    expect(f.bridge.setDefaultEngine).toHaveBeenCalledWith('t1', 'codex')
  })

  it('neither signed in: one line with a link to the Bridge dashboard', async () => {
    signedIn(false, false)
    f.bridge.getConfig.mockResolvedValue({ serverUrl: 'wss://bridge.example.test/ws/session' })
    const node = render()
    expect(text(node)).toContain('Neither Claude nor ChatGPT is signed in on this Bridge server.')
    expect(text(node)).not.toContain('Claude is not signed in')
    expect(claudeModels(node).every(o => o.disabled)).toBe(true)
    expect(gptModel(node).disabled).toBe(true)
    const link = findButton(node, 'Open the Bridge dashboard')
    link.props.onClick()
    await vi.waitFor(() => expect(f.bridge.openExternal).toHaveBeenCalledWith('https://bridge.example.test/ui'))
  })

  it('a sign-in pushed by the server enables the engine without reopening anything', () => {
    signedIn(true, false)
    expect(gptModel(render()).disabled).toBe(true)
    signedIn(true, true)
    expect(gptModel(render()).disabled).toBe(false)
  })
})

describe('model selector with a family-variant engine', () => {
  const neon = {
    id: 'gemini-4-neon', model: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon', description: '', isDefault: true,
    defaultReasoningEffort: 'high', reasoningEfforts: ['low', 'high'], efforts: { low: 'gemini-4-neon-low', high: 'gemini-4-neon-high' },
  }
  const opus = {
    id: 'claude-opus-5-6', model: 'claude-opus-5-6-medium', displayName: 'Claude Opus 5.6', description: '', isDefault: false,
    defaultReasoningEffort: 'medium', reasoningEfforts: ['low', 'medium'], efforts: { low: 'claude-opus-5-6-low', medium: 'claude-opus-5-6-medium' },
  }
  const loggedIn = { loggedIn: true, reason: null }

  beforeEach(() => {
    reset()
    receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn, antigravity: loggedIn } })
    receiveEngineModels({ engine: 'antigravity', models: [neon, opus] })
  })

  it('is absent while the server neither signs it in nor lists it', () => {
    engineCatalogs.value = { codex: { engine: 'codex', models: [gpt] } }
    receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn } })
    tab('claude', 'claude-opus-5-6')
    const node = render()
    expect(rows(node).map(r => r.name)).not.toContain('Antigravity')
    node.props.onToggle()
    expect(f.bridge.requestEngineModels.mock.calls.map(c => c[1])).not.toContain('antigravity')
  })

  it('continues a Claude chat on it with the engine named; the same family in another engine is not selected', () => {
    tab('claude', 'claude-opus-5-6')
    const node = render()
    const agyOpus = submenu(node, 'Antigravity').find(o => o.name === 'Claude Opus 5.6')!
    // No text from the engine: the model's levels describe it.
    expect(agyOpus).toMatchObject({ selected: false, description: 'Low, Medium effort' })
    expect(submenu(node, 'Antigravity').find(o => o.name === 'Gemini 4 Neon')?.description).toBe('Default Antigravity model · Low, High effort')
    expect(pickNote(node, 'Antigravity')).toBe('This chat will continue with Antigravity.')
    expect(submenu(node, 'Claude').find(o => o.name === 'Opus 5.6')?.selected).toBe(true)
    agyOpus.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'claude-opus-5-6-medium', 'antigravity', expect.objectContaining({ entries: expect.any(Array) }))
  })

  it('selects the family of any variant, picking it again changes nothing, another family keeps the level', () => {
    tab('antigravity', 'gemini-4-neon-low', { effort: 'low' })
    const node = render()
    expect(node.props.trigger.props.label).toBe('Gemini 4 Neon')
    expect(row(node, 'Antigravity').current).toBe('Gemini 4 Neon')
    const family = submenu(node, 'Antigravity').find(o => o.name === 'Gemini 4 Neon')!
    expect(family.selected).toBe(true)
    expect(pickNote(node, 'Claude')).toBe('This chat will continue with Claude.')
    expect(pickNote(node, 'Antigravity')).toBeUndefined()
    family.onClick()
    expect(f.bridge.changeModel).not.toHaveBeenCalled()
    submenu(render(), 'Antigravity').find(o => o.name === 'Claude Opus 5.6')!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', 'claude-opus-5-6-low', 'antigravity')
  })

  it.each([false, null])('handles the 6.3.289 catalog error from a healthy chat (loggedIn %s)', loggedInState => {
    tab('claude', 'claude-opus-5-6')
    const error = 'Antigravity is not signed in on this Bridge server. Ask an administrator to sign in from the dashboard.'
    receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn, antigravity: { loggedIn: loggedInState, reason: null } } })
    receiveEngineModels({ engine: 'antigravity', models: [], error })
    const detail = loggedInState === false ? 'Signed out' : 'Unavailable'
    const node = render()
    expect(row(node, 'Antigravity')).toMatchObject({ detail, disabledReason: error })
    expect(mainAgent(node, 'Antigravity')).toMatchObject({ disabled: true, description: detail, disabledReason: error })
    receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn, antigravity: loggedIn } })
    expect(mainAgent(render(), 'Antigravity').disabled).toBe(false)
  })

  it('distinguishes no reply from an error that includes cached models', () => {
    tab('claude', 'claude-opus-5-6')
    const error = 'No list available'
    receiveEngineModels({ engine: 'antigravity', models: [], error, noReply: true })
    expect(mainAgent(render(), 'Antigravity').disabled).toBe(false)
    receiveEngineModels({ engine: 'antigravity', models: [neon], error })
    expect(row(render(), 'Antigravity')).toMatchObject({ detail: 'Unavailable', disabledReason: error })
    receiveEngineModels({ engine: 'antigravity', models: [neon] })
    expect(mainAgent(render(), 'Antigravity').disabled).toBe(false)
  })

  it('offers it as the main agent and greys it out when signed out', () => {
    tab('claude', 'claude-opus-5-6')
    submenu(render(), 'Main agent for new chats').find(o => o.name === 'Antigravity')!.onClick()
    expect(f.bridge.setDefaultEngine).toHaveBeenCalledWith('t1', 'antigravity')
    defaultEngine.value = 'claude'
    receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn, antigravity: { loggedIn: false, reason: 'Antigravity is not signed in.' } } })
    const node = render()
    expect(submenu(node, 'Antigravity').find(o => o.name === 'Gemini 4 Neon')?.disabled).toBe(true)
    expect(submenu(node, 'Main agent for new chats').find(o => o.name === 'Antigravity'))
      .toMatchObject({ disabled: true, description: 'Signed out', disabledReason: 'Antigravity is not signed in.' })
  })
})

function findButton(node: VNode<any>, label: string): VNode<any> {
  let hit: VNode<any> | undefined
  walk(node.props.children, v => {
    if (!hit && v.type === Button && [v.props.children].flat().includes(label)) hit = v
  })
  if (!hit) throw new Error(`no button ${label}`)
  return hit
}

describe('another engine\'s model switches the chat at once, for every engine', () => {
  beforeEach(reset)
  const loggedIn = { loggedIn: true, reason: null }
  const neon = { id: 'gemini-4-neon', model: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon', description: '', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }

  it.each([['claude', 'claude-opus-5-6'], ['codex', 'gpt-5.5'], ['antigravity', 'gemini-4-neon-low']] as const)(
    'a %s chat names its engine on the trigger and moves on the first pick, without a question', (engine, model) => {
      receiveAgentPreferences({ auth: { claude: loggedIn, codex: loggedIn, antigravity: loggedIn } })
      receiveEngineModels({ engine: 'antigravity', models: [neon] })
      tab(engine, model)
      const node = render()
      expect(node.props.trigger.props.owner).toBe({ claude: 'Claude', codex: 'ChatGPT', antigravity: 'Antigravity' }[engine])
      const other = rows(node).find(r => r.id !== engine && r.id !== 'main-agent' && r.id !== 'effort-level' && submenu(node, r.name).length > 0)!
      node.props.onToggle()
      expect(pickNote(render(), other.name)).toBe(`This chat will continue with ${other.name}.`)
      submenu(render(), other.name)[0]!.onClick()
      expect(f.bridge.changeModel).toHaveBeenCalledTimes(1)
      expect(f.bridge.changeModel).toHaveBeenCalledWith('t1', expect.any(String), other.id, expect.objectContaining({ entries: expect.any(Array) }))
      // The pick closes the menu like any other choice in it.
      expect(render().props.open).toBe(false)
    })
})
