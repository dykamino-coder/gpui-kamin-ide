import { beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { ToolCounterToast } from './ToolCounterToast'

const fixture = vi.hoisted(() => ({
  entries: new Map<string, unknown[]>(),
  working: new Map<string, boolean>(),
  version: 0,
}))
vi.mock('@preact/signals', () => ({ useComputed: (fn: () => unknown) => ({ value: fn() }) }))
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/jsonl', () => ({
  jsonlEntriesByTab: {
    get value() {
      return fixture.entries
    },
  },
  getJsonlStructureVersion: () => fixture.version,
}))
vi.mock('../../signals/ui', () => ({
  tabWorking: {
    get value() {
      return fixture.working
    },
  },
}))

const user = (content: unknown): JsonlEntryData =>
  ({ type: 'user', uuid: `u${Math.random()}`, message: { role: 'user', content } }) as JsonlEntryData
const assistant = (ids: string[]): JsonlEntryData =>
  ({
    type: 'assistant',
    uuid: `a${Math.random()}`,
    message: { role: 'assistant', content: ids.map((id) => ({ type: 'tool_use', id, name: 'Read', input: {} })) },
  }) as JsonlEntryData
const result = (id: string) => user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }])

function text(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  return text((node as { props?: { children?: unknown } }).props?.children)
}

beforeEach(() => {
  fixture.version++
  fixture.entries = new Map([['tab', [user('go'), assistant(['t1', 't2', 't3']), result('t1')]]])
})

it('shows tools in flight while the turn runs', () => {
  fixture.working = new Map([['tab', true]])
  expect(text(ToolCounterToast())).toBe('2 pending · 1 done')
})

it('keeps the active count across metadata and ignores subagent tools', () => {
  fixture.working = new Map([['tab', true]])
  fixture.entries.get('tab')!.push({ ...user('system'), isMeta: true },
    { ...user('other'), isSidechain: true }, { ...assistant(['child']), isSidechain: true })
  expect(text(ToolCounterToast())).toBe('2 pending · 1 done')
})

it('shows nothing once the turn ended, whatever calls stayed without a paired result', () => {
  // Live (Antigravity 1.0.153): "24 pending · 52 done" stayed after the turn;
  // an interrupted Claude or ChatGPT turn leaves calls without results too.
  fixture.working = new Map([['tab', false]])
  expect(ToolCounterToast()).toBeNull()
})
