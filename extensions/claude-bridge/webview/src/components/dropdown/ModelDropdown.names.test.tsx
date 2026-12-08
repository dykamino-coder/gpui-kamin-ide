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
import { KNOWN_ENGINES, type CodexModelInfo, type TabInfo } from '../../../shared/types'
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

function trigger(engine: 'codex' | 'antigravity', model: string): { label: string; row: string | null } {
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
    if (typeof v.type === 'function' && (v.type as { name?: string }).name === 'EngineRow' && v.props.name === own) row = v.props.current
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

  it('shows the id only for a model no list ever named', () => {
    keepModelNames({ codex: [sol] }, () => {})
    expect(trigger('codex', 'gpt-9-unlisted').label).toBe('gpt-9-unlisted')
  })
})
