// The selector, its engine row and the switch dividers name a model as its
// engine's list does — also for a chat whose engine list is not here (a
// reopened chat not connected yet, a list read that failed). Lists are
// recorded shapes: agy's families (`Gemini 4 Hydrogen (Medium)` lines) and
// the stand's codex catalog (gpt-6.2-sol → GPT-6.2-Sol).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VNode } from 'preact'

const f = vi.hoisted(() => ({
  state: [] as unknown[],
  cursor: 0,
  saved: [] as unknown[],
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
import { SystemEntry } from '../jsonl-viewer/SystemEntry'
import { activeTabId, tabs } from '../../signals/tabs'
import { engineCatalogs, engines, keepModelNames, lastModelNames, receiveEngineModels } from '../../signals/agent'
import { KNOWN_ENGINES, type CodexModelInfo, type TabInfo } from '@kamin/bridge-contracts/types'
import type { JsonlEntryData } from '../../types/jsonl'

const hydrogen: CodexModelInfo = {
  id: 'gemini-4-hydrogen',
  model: 'gemini-4-hydrogen-medium',
  displayName: 'Gemini 4 Hydrogen',
  description: '',
  isDefault: false,
  defaultReasoningEffort: 'medium',
  reasoningEfforts: ['low', 'medium', 'high'],
  efforts: { low: 'gemini-4-hydrogen-low', medium: 'gemini-4-hydrogen-medium', high: 'gemini-4-hydrogen-high' },
}
const sol: CodexModelInfo = {
  id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', description: '',
  isDefault: true, defaultReasoningEffort: 'high', reasoningEfforts: ['high'],
}

function trigger(engine: 'claude' | 'codex' | 'antigravity', model: string): { label: string; row: string | null } {
  tabs.value = [{ id: 't1', engine, model, status: 'disconnected' } as unknown as TabInfo]
  activeTabId.value = 't1'
  f.cursor = 0
  const node = ModelDropdown() as VNode<any>
  let row: string | null = null
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object') return
    const v = n as VNode<any>
    const own = KNOWN_ENGINES.find(info => info.id === engine)!.name
    if (typeof v.type === 'function' && (v.type as { name?: string }).name === 'SubmenuRow' && v.props.name === own) row = v.props.current
    walk(v.props?.children)
  }
  walk(node.props.children)
  return { label: node.props.trigger.props.label, row }
}

function divider(engine: string, model: string): string {
  let n = SystemEntry({ entry: { type: 'system', subtype: 'engine_switch', uuid: 'm', engine, model, content: `→ ${model}` } as unknown as JsonlEntryData }) as any
  while (typeof n.type === 'function') n = n.type(n.props)
  const text = (x: any): string =>
    x == null || typeof x === 'boolean' ? '' : typeof x === 'string' || typeof x === 'number' ? String(x)
      : Array.isArray(x) ? x.map(text).join('') : typeof x.type === 'function' ? '' : text(x.props.children)
  return text(n)
}

beforeEach(() => {
  f.state = []
  f.saved = []
  engines.value = KNOWN_ENGINES
  engineCatalogs.value = {}
  lastModelNames.value = {}
})

describe('a model is named by its engine, connected or not', () => {
  it('names cold selections without offering unavailable models or changing engine identity', () => {
    const model = 'gpt-6.3-astra'
    expect(trigger('codex', model)).toEqual({ label: 'GPT-6.3-Astra', row: 'GPT-6.3-Astra' })
    expect(divider('codex', model)).toContain('→ GPT-6.3-Astra')
    expect(trigger('antigravity', model).label).toBe(model)
    expect(trigger('antigravity', 'gemini-4-hydrogen-high').label).toBe('Gemini 4 Hydrogen')
    expect(engineCatalogs.value).toEqual({})
    keepModelNames({ codex: [{ id: model, model, displayName: 'Saved Astra' }] }, () => {})
    expect(trigger('codex', model).label).toBe('Saved Astra')
    receiveEngineModels({ engine: 'codex', models: [{ ...sol, id: model, model, displayName: 'Live Astra' }] })
    expect(trigger('codex', model).label).toBe('Live Astra')
  })

  it('names the model of a reopened chat from the lists the host kept', () => {
    // KaminIDE restarted: the host's settings hold the lists last received.
    keepModelNames({ antigravity: [hydrogen], codex: [sol] }, (names) => f.saved.push(names))
    expect(trigger('antigravity', 'gemini-4-hydrogen-medium')).toEqual({ label: 'Gemini 4 Hydrogen', row: 'Gemini 4 Hydrogen' })
    expect(trigger('codex', 'gpt-6.2-sol')).toEqual({ label: 'GPT-6.2-Sol', row: 'GPT-6.2-Sol' })
    expect(divider('antigravity', 'gemini-4-hydrogen-high')).toContain('→ Gemini 4 Hydrogen')
    expect(divider('codex', 'gpt-6.2-sol')).toContain('→ GPT-6.2-Sol')
  })

  it('keeps the names when a later list read fails, and hands new lists to the host', () => {
    keepModelNames(undefined, (names) => f.saved.push(names))
    receiveEngineModels({ engine: 'antigravity', models: [hydrogen] })
    receiveEngineModels({ engine: 'antigravity', models: [], error: 'Antigravity model list is unavailable' })
    expect(trigger('antigravity', 'gemini-4-hydrogen-medium').label).toBe('Gemini 4 Hydrogen')
    expect(divider('antigravity', 'gemini-4-hydrogen-medium')).toContain('→ Gemini 4 Hydrogen')
    expect(f.saved.at(-1)).toEqual({
      antigravity: [{ id: hydrogen.id, model: hydrogen.model, displayName: hydrogen.displayName, efforts: hydrogen.efforts }],
    })
  })

  it('prefers the last server label to a built-in default and saves a fast reply received before startup', () => {
    keepModelNames({ claude: [{ id: 'opus', model: 'claude-opus-5-6', displayName: 'Server Opus' }] }, () => {})
    expect(trigger('claude', 'claude-opus-5-6').label).toBe('Server Opus')
    receiveEngineModels({ engine: 'codex', models: [sol] })
    keepModelNames({}, names => f.saved.push(names))
    expect(f.saved.at(-1)).toMatchObject({ codex: [{ displayName: sol.displayName }] })
    receiveEngineModels({ engine: 'codex', models: [sol] })
    expect(f.saved).toHaveLength(1)
  })

  it('retains omitted labels across a partial reply and restart without offering old models', () => {
    const retired = { ...sol, id: 'private-v1', model: 'private-v1', displayName: 'Archived model' }
    keepModelNames({ codex: [retired] }, names => f.saved.push(names))
    receiveEngineModels({ engine: 'codex', models: [sol] })
    expect(trigger('codex', retired.model).label).toBe('Archived model')
    expect(divider('codex', retired.model)).toContain('→ Archived model')
    expect(engineCatalogs.value.codex?.models).toEqual([sol])
    lastModelNames.value = {}
    engineCatalogs.value = {}
    receiveEngineModels({ engine: 'codex', models: [sol] })
    keepModelNames(f.saved[0], () => {})
    expect(trigger('codex', retired.model).row).toBe('Archived model')
    receiveEngineModels({ engine: 'claude', models: [] })
    expect(trigger('claude', retired.model).label).toBe(retired.model)
  })

  it('bounds past names without truncating a live catalog or saving the same reply twice', () => {
    const large = Array.from({ length: 80 }, (_, i) => ({ ...sol, id: 'm' + i, model: 'm' + i, displayName: 'M ' + i }))
    keepModelNames({}, names => f.saved.push(names))
    receiveEngineModels({ engine: 'codex', models: large })
    expect(lastModelNames.value.codex).toHaveLength(80)
    receiveEngineModels({ engine: 'codex', models: [sol] })
    receiveEngineModels({ engine: 'codex', models: [sol] })
    expect(lastModelNames.value.codex).toHaveLength(65)
    expect(f.saved).toHaveLength(2)
  })

  it('keeps old variant labels across a catalog change without restoring a retired effort', () => {
    const old = { ...hydrogen, displayName: 'Server Hydrogen', efforts: { high: 'custom-2026-high' } }
    const current = { ...hydrogen, efforts: { high: 'custom-2027-high' } }
    keepModelNames({ antigravity: [old] }, names => f.saved.push(names))
    receiveEngineModels({ engine: 'antigravity', models: [current] })
    expect(trigger('antigravity', 'custom-2026-high').label).toBe('Server Hydrogen')
    expect(engineCatalogs.value.antigravity?.models).toEqual([current])
    receiveEngineModels({ engine: 'antigravity', models: [current] })
    expect(f.saved).toHaveLength(1)
    lastModelNames.value = {}
    engineCatalogs.value = {}
    keepModelNames(f.saved[0], () => {})
    expect(divider('antigravity', 'custom-2026-high')).toContain('→ Server Hydrogen')
    expect(trigger('antigravity', 'custom-2027-high').label).toBe('Gemini 4 Hydrogen')
    const revived = { ...current, efforts: old.efforts, displayName: 'Current family' }
    receiveEngineModels({ engine: 'antigravity', models: [revived] })
    expect(trigger('antigravity', 'custom-2026-high').label).toBe('Current family')
  })

  it('shows the id only for a model no list ever named', () => {
    keepModelNames({ codex: [sol] }, () => {})
    expect(trigger('codex', 'gpt-9-unlisted').label).toBe('gpt-9-unlisted')
  })
})
