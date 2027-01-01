// @vitest-environment jsdom
// The chat's context chip shows what each engine itself reports, one way for
// all three. Journal rows are recorded shapes (numbers only) as the server
// writes them; snapshots come from the server's one context helper.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ submitText: vi.fn() }) }))

import { SessionStats } from './SessionStats'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { setTabUsage, usageByTab } from '../../signals/session-usage'
import { engineContextUsage } from '@kamin/bridge-contracts/session-usage'
import type { EngineContextFact } from '@kamin/bridge-contracts/engine-accounting'
import type { SessionUsage, TabInfo } from '@kamin/bridge-contracts/types'

type Engine = 'claude' | 'codex' | 'antigravity'
const MODEL: Record<Engine, string> = {
  claude: 'claude-haiku-5-5',
  codex: 'gpt-6.2-sol',
  antigravity: 'gemini-4-hydrogen-medium',
}

let container: HTMLDivElement
const chip = (): HTMLElement => container.firstElementChild as HTMLElement

function show(engine: Engine, entries: unknown[], usage?: SessionUsage): void {
  tabs.value = [{ id: 't1', engine, model: MODEL[engine] } as unknown as TabInfo]
  activeTabId.value = 't1'
  jsonlEntriesByTab.value = new Map([['t1', entries as never]])
  if (usage) setTabUsage('t1', usage)
  act(() => { render(<SessionStats variant="pills" />, container) })
}

const snapshot = (engine: Engine, fact: EngineContextFact | null, window: number | null = null): SessionUsage => ({
  windows: [],
  ...engineContextUsage(fact, window),
  autoCompactAt: null,
  model: MODEL[engine],
  effort: null,
  observedAt: '2026-12-08T07:43:38.000Z',
  engine,
})

describe('context chip: one reading for every engine', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    usageByTab.value = new Map()
  })
  afterEach(() => {
    act(() => { render(null, container) })
    container.remove()
  })

  it('shows an Antigravity journal by its own count of its own window, not as an estimate', () => {
    show('antigravity', [
      {
        type: 'system', subtype: 'api_usage', engine: 'antigravity', usageKind: 'response',
        model: 'gemini-4-hydrogen-medium', timestamp: '2026-12-08T07:43:35Z',
        usage: { input_tokens: 33465, cache_read_input_tokens: 0, output_tokens: 24 },
      },
      {
        type: 'system', subtype: 'engine_context', engine: 'antigravity',
        timestamp: '2026-12-08T07:43:37.686Z', contextTokens: 43648, contextWindow: 1048576,
      },
    ])
    expect(chip().textContent).toBe('Context4%43.6K')
    expect(chip().getAttribute('title')).toBe('Context: 43.6K / 1M')
  })

  it('shows a codex journal by its own count (total tokens of the last response)', () => {
    show('codex', [
      {
        type: 'system', subtype: 'api_usage', engine: 'codex', model: 'gpt-6.2-sol', timestamp: '2026-12-04T10:38:57Z',
        usage: { input_tokens: 2378, cache_read_input_tokens: 19072, cache_creation_input_tokens: 0, output_tokens: 18 },
        contextWindow: 475000,
      },
      {
        type: 'system', subtype: 'engine_context', engine: 'codex', timestamp: '2026-12-04T10:38:57Z',
        contextTokens: 21468, contextWindow: 475000,
      },
    ])
    expect(chip().textContent).toBe('Context5%21.5K')
    expect(chip().getAttribute('title')).toBe('Context: 21.5K / 475K')
  })

  // Owner plan task 5: missing statistics show as no data, not as zero cost.
  it.each(['claude', 'codex', 'antigravity'] as const)('%s: a chat with no usage line shows no data, never $0.00', (engine) => {
    show(engine, [], snapshot(engine, { tokens: 30681, window: 1048576 }))
    const cost = chip().nextElementSibling as HTMLElement
    expect(cost.textContent).toBe('no data')
    expect(cost.querySelector('[data-cost-engine]')).toBeNull()
    expect(cost.getAttribute('title')).toMatch(/No usage reported/)
  })

  it.each(['claude', 'codex', 'antigravity'] as const)('%s: a live count shows the same chip', (engine) => {
    show(engine, [], snapshot(engine, { tokens: 30681, window: 1048576 }))
    expect(chip().textContent).toBe('Context3%30.7K')
    expect(chip().getAttribute('title')).toBe('Context: 30.7K / 1M')
  })

  it.each(['claude', 'codex', 'antigravity'] as const)('%s: zero is shown as zero, unknown never as zero', (engine) => {
    show(engine, [], snapshot(engine, { tokens: 0, window: 1048576 }))
    expect(chip().textContent).toBe('Context0%0')
    act(() => { render(null, container) })
    usageByTab.value = new Map()
    show(engine, [], snapshot(engine, null, 1048576))
    expect(container.textContent).not.toContain('0%')
  })

  it('says one word, not a dash, until the agent a chat was switched to counts its context', () => {
    show('codex', [
      { type: 'assistant', model: MODEL.claude, timestamp: '2026-12-04T10:38:57Z', message: { id: 'm1', usage: { input_tokens: 21000, output_tokens: 18 } } },
      { type: 'system', subtype: 'engine_switch', engine: 'codex', timestamp: '2026-12-04T10:39:57Z' },
    ])
    expect(chip().textContent).toBe('Contextpending')
    expect(chip().getAttribute('title')).toMatch(/after its first answer/)
  })
})
