// A dormant chat (reopened, its CLI not started) has no connection to report its
// model, so its tab carries none. The selector must still show the model the
// chat's own history last answered on, not the engine's default for new chats.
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
    return [
      f.state[i],
      (value: unknown) => {
        f.state[i] = value
      },
    ]
  },
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: () => ({ current: null }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))

import { ModelDropdown } from './ModelDropdown'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { engineCatalogs, engines, lastModelNames } from '../../signals/agent'
import { KNOWN_ENGINES, type TabInfo } from '@kamin/bridge-contracts/types'
import type { JsonlEntryData } from '../../types/jsonl'

function label(tab: Partial<TabInfo>, entries: unknown[]): string {
  tabs.value = [{ id: 't1', status: 'disconnected', ...tab } as unknown as TabInfo]
  activeTabId.value = 't1'
  jsonlEntriesByTab.value = new Map([['t1', entries as JsonlEntryData[]]])
  f.cursor = 0
  const node = ModelDropdown() as VNode<any>
  return node.props.trigger.props.label
}

const answer = (model: string) => ({
  type: 'assistant',
  uuid: model,
  message: { role: 'assistant', model, content: [] },
})

beforeEach(() => {
  f.state = []
  engines.value = KNOWN_ENGINES
  engineCatalogs.value = {}
  lastModelNames.value = {}
})

describe('a dormant chat shows its own model', () => {
  it('names the model of the last answer when the tab reports none', () => {
    expect(label({}, [answer('claude-sonnet-5-6'), answer('claude-haiku-5-5'), { type: 'user', uuid: 'u' }])).toBe(
      'Haiku 5.5',
    )
  })

  it('skips synthetic answers and keeps the default for a chat that never answered', () => {
    expect(label({}, [answer('claude-haiku-5-5'), answer('<synthetic>')])).toBe('Haiku 5.5')
    expect(label({}, [{ type: 'user', uuid: 'u' }])).toBe('Opus 5.6')
  })

  it('uses the last switch before the new model answers, even within one engine', () => {
    const switched = { type: 'system', subtype: 'engine_switch', engine: 'codex', model: 'gpt-6.3-astra' }
    const history = [answer('claude-haiku-5-5'), switched, answer('<synthetic>')]
    expect(label({ engine: 'codex' }, history)).toBe('GPT-6.3-Astra')
    expect(label({ engine: 'codex' }, [...history, { ...switched, model: 'gpt-6.2-sol' }])).toBe('GPT-6.2-Sol')
    expect(label({ engine: 'codex' }, [...history, answer('gpt-6.2-sol')])).toBe('GPT-6.2-Sol')
  })

  it('does not borrow a model from another engine when replay is incomplete', () => {
    const old = { ...answer('claude-haiku-5-5'), engine: 'claude' }
    const switched = { type: 'system', subtype: 'engine_switch', engine: 'codex', model: null }
    expect(label({ engine: 'codex' }, [old])).toBe('ChatGPT')
    expect(label({ engine: 'codex' }, [answer('claude-haiku-5-5'), switched])).toBe('ChatGPT')
    expect(label({ engine: 'claude' }, [old, { ...switched, model: 'gpt-6.3-astra' }])).toBe('Opus 5.6')
  })

  it('lets the model the connection reports win over the history', () => {
    expect(label({ model: 'claude-sonnet-5-6' }, [answer('claude-haiku-5-5')])).toBe('Sonnet 5.6')
  })
})
