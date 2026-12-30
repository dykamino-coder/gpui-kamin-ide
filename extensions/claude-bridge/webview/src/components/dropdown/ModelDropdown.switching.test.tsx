import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  useEffect: (effect: () => void) => { effect() },
  useLayoutEffect: () => {},
  useRef: () => ({ current: null }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))

import { ModelDropdown } from './ModelDropdown'
import { DropdownOption } from './DropdownOption'
import { activeTabId, tabs } from '../../signals/tabs'
import { catalogsLoading, engineCatalogs, engines, receiveEngineModels } from '../../signals/agent'
import { chatEngine, engineSwitchByTab, engineSwitchSettledBy, endEngineSwitch, installEngineSwitch, SWITCH_NO_ANSWER_MS } from '../../signals/engine-switch'
import { toasts } from '../../signals/toasts'
import { tabActivity } from '../../signals/ui'
import { pickSettled, pickWaits } from '../../signals/waiting-pick'
import { KNOWN_ENGINES, type TabInfo } from '@kamin/bridge-contracts/types'

function render(): VNode<any> {
  f.cursor = 0
  return ModelDropdown() as VNode<any>
}
function walk(node: unknown, visit: (v: VNode<any>) => void): void {
  if (Array.isArray(node)) return node.forEach(n => walk(n, visit))
  if (!node || typeof node !== 'object') return
  const v = node as VNode<any>
  visit(v)
  walk(v.props?.children, visit)
}
const options = (node: unknown) => {
  const found: Array<{ name: string; disabled?: boolean; onClick: () => void }> = []
  walk(node, v => { if (v.type === DropdownOption) found.push(v.props) })
  return found
}
const trigger = (node: VNode<any>) => node.props.trigger.props as { label: string; owner: string | null; secondaryLabel: string | null; icon: VNode<any> }
const status = (node: VNode<any>): string | undefined => {
  let found: string | undefined
  walk(node.props.children, v => { if (v.props?.role === 'status') found = [v.props.children].flat().join('') })
  return found
}

const gpt = { id: 'gpt-5.5', model: 'gpt-5.5', displayName: 'GPT-5.5', description: 'Frontier', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }

/** A bridge whose events the test fires. */
function events() {
  const listeners = new Map<string, (...args: any[]) => void>()
  const on = (name: string) => (cb: (...args: any[]) => void) => { listeners.set(name, cb); return () => listeners.delete(name) }
  return {
    bridge: { onEngineSwitchProgress: on('progress') } as any,
    // session-restarted reaches the switch through the page's one listener of it (useBridgeListeners).
    fire: (name: string, ...args: any[]) =>
      name === 'restarted' ? engineSwitchSettledBy(args[1]) && endEngineSwitch(args[0]) : listeners.get(name)!(...args),
  }
}

describe('engine switch feedback in the model selector', () => {
  let uninstall = () => {}
  beforeEach(() => {
    f.state = []
    for (const fn of Object.values(f.bridge)) fn.mockReset()
    engines.value = KNOWN_ENGINES
    engineCatalogs.value = {}
    catalogsLoading.value = new Set()
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    tabs.value = [{ id: 't1', engine: 'claude', model: 'claude-opus-5-6' } as unknown as TabInfo]
    activeTabId.value = 't1'
    toasts.value = []
  })
  afterEach(() => {
    uninstall()
    endEngineSwitch('t1')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const pickGpt = () => options(render()).find(o => o.name === 'GPT-5.5')!.onClick()

  it('shows the pick at once with its step, sends it once and blocks a second pick', () => {
    const { bridge, fire } = events()
    uninstall = installEngineSwitch(bridge)
    pickGpt()
    expect(f.bridge.changeModel).toHaveBeenCalledOnce()
    let node = render()
    expect(trigger(node)).toMatchObject({ label: 'GPT-5.5', owner: 'ChatGPT', secondaryLabel: 'Starting ChatGPT…' })
    expect(status(node)).toContain('New messages will go to ChatGPT.')
    const models = (n: VNode<any>) => options(n).filter(o => o.name === 'GPT-5.5' || o.name.startsWith('Opus'))
    expect(models(node).length).toBeGreaterThan(1)
    expect(models(node).every(o => o.disabled)).toBe(true)
    // A second click (the option is disabled, but a stale one may still fire).
    options(node).find(o => o.name === 'GPT-5.5')!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledOnce()

    fire('progress', 't1', { step: 'stopping' })
    expect(trigger(render()).secondaryLabel).toBe('Stopping Claude…')
    fire('restarted', 't1', { sessionId: 's2', engine: 'codex', model: 'gpt-5.5', engineSwitch: { prepareMs: 1, startMs: 2 } })
    expect(engineSwitchByTab.value.has('t1')).toBe(false)
  })

  it.each([
    ['codex', 'claude', 'claude-opus-5-6', 'Claude', 'Opus 5.6'],
    ['claude', 'antigravity', 'gemini-4-neon-high', 'Antigravity', 'Gemini 4 Neon'],
    ['antigravity', 'codex', 'gpt-5.5', 'ChatGPT', 'GPT-5.5'],
  ] as const)('a fresh view addresses Send to the displayed destination from %s to %s', (engine, to, model, owner, label) => {
    const { bridge, fire } = events()
    uninstall = installEngineSwitch(bridge)
    receiveEngineModels({ engine: 'antigravity', models: [
      { ...gpt, id: 'neon', model: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon' },
    ] })
    const tab = { ...tabs.peek()[0]!, engine, model: undefined }
    tabs.value = [{ ...tab, goesTo: { engine: to, model } }]
    expect(trigger(render())).toMatchObject({ owner, label })
    expect(chatEngine(tab.id)).toBe(to)
    expect(engineSwitchByTab.peek().get(tab.id)?.pickedHere).toBe(false)
    fire('progress', tab.id, { step: 'handover' })
    expect(trigger(render()).secondaryLabel).toContain(owner)
    pickGpt()
    expect(f.bridge.changeModel).not.toHaveBeenCalled()
    tabs.value = [tab]
    expect(chatEngine(tab.id)).toBe(engine)
    expect(trigger(render()).owner).not.toBe(owner)
  })

  it('an acknowledged pick follows the list even after the local timeout', () => {
    vi.useFakeTimers()
    uninstall = installEngineSwitch(events().bridge)
    const original = tabs.peek()
    pickGpt()
    tabs.value = [{ ...original[0]!, goesTo: { engine: 'codex', model: gpt.model } }]
    vi.advanceTimersByTime(SWITCH_NO_ANSWER_MS)
    expect(toasts.peek()).toHaveLength(0)
    expect(chatEngine('t1')).toBe('codex')
    tabs.value = original
    expect(chatEngine('t1')).toBe('claude')
  })

  it('ends on a refusal: the chat keeps its engine and picks work again', () => {
    const { bridge, fire } = events()
    uninstall = installEngineSwitch(bridge)
    pickGpt()
    fire('restarted', 't1', { inPlace: true, engineNotice: 'Could not switch the agent: ChatGPT is not signed in.' })
    const node = render()
    expect(trigger(node)).toMatchObject({ owner: 'Claude', label: 'Opus 5.6' })
    expect(options(node).find(o => o.name === 'GPT-5.5')!.disabled).toBe(false)
    pickGpt()
    expect(f.bridge.changeModel).toHaveBeenCalledTimes(2)
  })

  it('keeps showing the pick while the chat opens on the engine it leaves', () => {
    const { bridge, fire } = events()
    uninstall = installEngineSwitch(bridge)
    pickGpt()
    const shown = { label: 'GPT-5.5', owner: 'ChatGPT', secondaryLabel: 'Starting ChatGPT…' }
    fire('restarted', 't1', { sessionId: 's1', engine: 'claude', leaving: true })
    expect(trigger(render())).toMatchObject(shown)
    fire('restarted', 't1', { inPlace: true, engineNotice: 'Claude is disabled by the administrator.', leaving: true })
    expect(trigger(render())).toMatchObject(shown)
    fire('restarted', 't1', { sessionId: 's2', engine: 'codex' })
    expect(engineSwitchByTab.value.has('t1')).toBe(false)
  })

  it('shows the pick at once in a chat that never opened and has not named its engine', () => {
    receiveEngineModels({ engine: 'claude', models: [{ ...gpt, id: 'haiku', model: 'claude-haiku-5-5', displayName: 'Haiku 5.5' }] } as never)
    tabs.value = [{ id: 't1', status: 'error' } as unknown as TabInfo]
    options(render()).find(o => o.name === 'Haiku 5.5')!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledOnce()
    expect(trigger(render())).toMatchObject({ label: 'Haiku 5.5', owner: 'Claude', secondaryLabel: 'Starting Claude…' })
  })

  it('ends once the tab runs the picked engine another way', () => {
    const { bridge } = events()
    uninstall = installEngineSwitch(bridge)
    pickGpt()
    tabs.value = [{ id: 't1', engine: 'codex', model: 'gpt-5.5' } as unknown as TabInfo]
    expect(engineSwitchByTab.value.has('t1')).toBe(false)
  })

  it('says so when the server never answers', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {})
    pickGpt()
    vi.advanceTimersByTime(SWITCH_NO_ANSWER_MS)
    expect(engineSwitchByTab.value.has('t1')).toBe(false)
    expect(toasts.value.at(-1)).toMatchObject({ type: 'error', message: 'The switch to ChatGPT got no answer from the server.' })
  })
})

describe('a model picked while the agent answers', () => {
  const opus = { id: 'opus', model: 'claude-opus-5-6', displayName: 'Opus 5.6', description: '', isDefault: true, defaultReasoningEffort: 'high', reasoningEfforts: ['low', 'high'] }
  const haiku = { ...opus, id: 'haiku', model: 'claude-haiku-5-5', displayName: 'Haiku 5.5', isDefault: false }
  const chat = (over: Partial<TabInfo> = {}) => { tabs.value = [{ id: 't2', engine: 'claude', model: 'claude-opus-5-6', effort: 'high', status: 'connected', ...over } as unknown as TabInfo] }
  const shown = () => { const { label, secondaryLabel } = trigger(render()); return [label, secondaryLabel] }
  beforeEach(() => {
    f.state = []
    f.bridge.changeModel.mockReset()
    engines.value = KNOWN_ENGINES
    receiveEngineModels({ engine: 'claude', models: [opus, haiku] } as never)
    chat()
    activeTabId.value = 't2'
    tabActivity.value = new Map([['t2', { rawTitle: '', isWorking: true }]])
  })
  afterEach(() => { pickSettled('t2'); tabActivity.value = new Map() })

  it('is shown at once and says when it applies', () => {
    expect(shown()).toEqual(['Opus 5.6', 'High'])
    options(render()).find(option => option.name === 'Haiku 5.5')!.onClick()
    expect(f.bridge.changeModel).toHaveBeenCalledOnce()
    expect(shown()).toEqual(['Haiku 5.5', 'after this answer'])
    pickWaits('t2', { effort: 'low' })
    expect(shown()).toEqual(['Haiku 5.5', 'Low · after this answer'])
    // The answer ended and the server changed both.
    chat({ model: 'claude-haiku-5-5', effort: 'low' })
    tabActivity.value = new Map()
    expect(shown()).toEqual(['Haiku 5.5', 'Low'])
  })

  it('goes back when the server refuses it or the connection is lost', () => {
    pickWaits('t2', { model: 'claude-haiku-5-5' })
    pickSettled('t2')
    expect(shown()).toEqual(['Opus 5.6', 'High'])
    pickWaits('t2', { model: 'claude-haiku-5-5' })
    chat({ status: 'disconnected' })
    expect(shown()).toEqual(['Opus 5.6', 'High'])
  })
})
