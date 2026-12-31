// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

// 1.0.171: the Agents panel listed a finished subagent as DONE and showed "No
// messages from this agent yet." The server sends a subagent's file only to a
// reader that names it, and the panel never named it: the result's
// "agentId: <id>" line was not read, and a running agent has no result yet.
// The panel here is fed as the KaminIDE host feeds it: the main transcript
// through the tools projection, the subagent batches as the server sends them.

const bridge = vi.hoisted(() => ({ onTabClosed: vi.fn(), selectSubagent: vi.fn(), warmSession: vi.fn(), downloadJsonl: vi.fn(), onJsonlDownloadProgress: () => () => {} }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { AgentHistoryIndex } from '@kamin/bridge-client/transcript'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { setSegmentIndex, dropSegmentIndex } from '../../signals/all-segments'
import { AgentsToolPanel } from './AgentsToolPanel'
import { childEntriesArrived, parseAgentEntries } from '../../signals/agent-lifecycle'
import { ingestAgentEntries, subagentTileState, tabAgentHistory, tabAgentTrees } from '../../signals/agents'
import { activeTabId, tabs } from '../../signals/tabs'
import { projectForTools } from '@kamin/bridge-client/transcript'
import { ALPHA, BETA, result, spawn, transcript } from './agents-panel-fixture'

const TAB = 'tab-agents'
let root: HTMLDivElement

beforeEach(() => {
  dropSegmentIndex(TAB)
  tabAgentTrees.value = new Map()
  tabAgentHistory.value = new Map()
  subagentTileState.value = new Map()
  activeTabId.value = TAB
  bridge.selectSubagent.mockClear()
  bridge.warmSession.mockClear()
  tabs.value = []
  root = document.createElement('div')
  document.body.appendChild(root)
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
})

/** The main transcript as a tools panel gets it. */
const main = (...records: unknown[]) => act(() => { parseAgentEntries(TAB, projectForTools(records)) })
/** A subagent batch as the server sends it: named by the type, keyed by the file. */
const sub = (agent: typeof ALPHA, stamped = true) =>
  act(() => void ingestAgentEntries(TAB, 'general-purpose', transcript(agent, stamped), `agent-${agent.id}`))
const draw = () => act(() => render(<AgentsToolPanel />, root))
const click = (text: string) => {
  const target = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  if (!target) throw new Error(`no button ${text}: ${root.textContent}`)
  act(() => target.click())
}

it('keeps filters and selected children in their own chats and forgets closed chats', () => {
  let close!: (id: string) => void
  bridge.onTabClosed.mockImplementation((cb: typeof close) => { close = cb; return () => {} })
  main(spawn, result(ALPHA))
  draw()
  click('Completed')
  click('Sleep then reply ALPHA')
  const other = 'other'
  act(() => {
    parseAgentEntries(other, projectForTools([spawn]))
    activeTabId.value = other
  })
  expect(root.textContent).toContain('Sleep then reply BETA')
  click('Sleep then reply BETA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(other, BETA.call)
  act(() => { activeTabId.value = TAB })
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.id)
  click('Agents')
  expect(root.textContent).toContain('Sleep then reply ALPHA')
  expect(root.textContent).not.toContain('Sleep then reply BETA')
  act(() => { close(other) })
  act(() => { activeTabId.value = other })
  expect(root.textContent).toContain('Sleep then reply BETA')
  expect(root.textContent).not.toContain('Loading agent history')
})

it('distinguishes loading a finished child from empty history and allows retry', () => {
  vi.useFakeTimers()
  try {
    main(spawn, result(ALPHA))
    draw()
    click('Completed')
    click('Sleep then reply ALPHA')
    expect(root.textContent).toContain('Loading agent history')
    expect(root.textContent).not.toContain('No messages')
    act(() => { vi.advanceTimersByTime(10_000) })
    click('Retry')
    expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.id)
    expect(bridge.selectSubagent.mock.calls.filter(([, id]) => id === ALPHA.id)).toHaveLength(2)
    sub(ALPHA)
    expect(root.textContent).not.toContain('Loading agent history')
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(root.textContent).not.toContain('Retry')
  } finally { vi.useRealTimers() }
})

it('opens a child outside the latest page without duplicating overlapping live entries', () => {
  // The index the server sends for these rows: 300 later messages in one
  // segment, and the agent rows of the shared lifecycle projection.
  const agents = new AgentHistoryIndex()
  for (const row of [spawn, result(ALPHA), result(BETA)]) agents.add(row as JsonlEntry)
  const index = () => ({ boundaries: [], counts: [300], agentRows: agents.snapshot() })
  setSegmentIndex(TAB, index())
  setSegmentIndex(TAB, index())
  draw()
  click('Completed')
  click('Sleep then reply BETA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, BETA.id)
  click('Agents')
  main(spawn, result(ALPHA), result(BETA))
  expect(root.textContent).toContain('Completed2')
  act(() => dropSegmentIndex(TAB))
  expect(root.textContent).toContain('Completed2')
})

it('keeps a confirmed cancellation separate from an error or a successful completion', () => {
  main(spawn, { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: ALPHA.call, asyncAgentId: ALPHA.id },
  ] } })
  draw()
  main({ type: 'system', subtype: 'task_notification', task_id: ALPHA.id, status: 'stopped' })
  click('Completed')
  expect(root.textContent).toContain('Active1')
  expect(root.textContent).toContain('Completed1')
  expect(root.textContent).toContain('stopped')
  expect(root.textContent).not.toContain('error')
})

// Owner plan task 5: a child whose engine gave no statistics (still running,
// or an engine without them) has no figures, never zero tokens or cost.
it('a child row without statistics shows no zero tokens or cost', () => {
  main(spawn, result(ALPHA))
  draw()
  const tree = tabAgentTrees.value.get(TAB)!
  const agents = [...tree.standaloneAgents.values()]
  expect(agents.length).toBe(2)
  expect(agents.filter((agent) => agent.totalTokens === undefined)).toHaveLength(1)
  const text = root.textContent ?? ''
  expect(text).not.toMatch(/\$\s?0(\.0+)?\b/)
  expect(text).not.toMatch(/\b0\s?(tok|tokens)\b/i)
})

it('two finished parallel subagents: each opens its own transcript', () => {
  main(spawn, result(ALPHA), result(BETA))
  draw()
  click('Completed')
  click('Sleep then reply ALPHA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.id)
  sub(ALPHA)
  sub(BETA)
  expect(root.textContent).toContain(ALPHA.word)
  expect(root.textContent).not.toContain(BETA.word)
  expect(root.textContent).not.toContain('No messages from this agent yet')
  click('Agents')
  click('Sleep then reply BETA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, BETA.id)
  expect(root.textContent).toContain(BETA.word)
})

it('follows a tall batch, respects reading above it and follows again at the end', () => {
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  const reader = root.querySelector<HTMLElement>('[class*="readerBody"]')!
  let height = 108
  let top = 0
  Object.defineProperties(reader, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 108 },
    scrollTop: { get: () => top, set: (y: number) => { top = Math.min(height - 108, y) } },
  })
  const append = (id: string) => act(() => {
    const row = { ...transcript(ALPHA)[1], uuid: id, message: { role: 'assistant', id, content: id } }
    ingestAgentEntries(TAB, 'general-purpose', [row], 'agent-' + ALPHA.id)
  })
  height = 346
  sub(ALPHA)
  expect(top).toBe(238)
  reader.scrollTop -= 24
  reader.dispatchEvent(new Event('scroll'))
  height += 16
  append('reading')
  expect(top).toBe(214)
  reader.scrollTop = height
  reader.dispatchEvent(new Event('scroll'))
  height += 252
  append('back-at-end')
  expect(top).toBe(height - 108)
})

it('tracks a resized agent transcript with the same rows and stops observing on exit', () => {
  const callbacks = new Map<Element, () => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private changed: () => void) {}
    observe(el: Element) { callbacks.set(el, this.changed) }
    disconnect() {
      for (const [el, changed] of callbacks) if (changed === this.changed) callbacks.delete(el)
    }
  })
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  sub(ALPHA)
  const reader = root.querySelector<HTMLElement>('[class*="readerBody"]')!
  let height = 346
  Object.defineProperties(reader, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 108 },
  })
  const resize = callbacks.get(reader.firstElementChild!)!
  resize()
  expect(reader.scrollTop).toBeGreaterThanOrEqual(238)
  reader.scrollTop = 100
  reader.dispatchEvent(new Event('scroll'))
  height = 514
  resize()
  expect(reader.scrollTop).toBe(100)
  reader.scrollTop = height - 108
  reader.dispatchEvent(new Event('scroll'))
  height = 820
  callbacks.get(reader)!()
  expect(reader.scrollTop).toBeGreaterThanOrEqual(712)
  click('Agents')
  // Список снова наблюдает за вкладками, но не за закрытым просмотром.
  expect([...callbacks.keys()]).toEqual([root.querySelector('[role="tablist"]')])
  act(() => render(null, root))
  expect(callbacks.size).toBe(0)
})

it('a running subagent is opened by its Agent call and shows what it wrote so far', () => {
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.call)
  sub(BETA)
  expect(root.textContent).not.toContain(BETA.word)
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.call)
  expect(root.querySelector('[data-tooltip="Download full agent transcript"]')).toBeNull()
  sub(ALPHA)
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.id)
  expect(root.querySelector('[data-tooltip="Download full agent transcript"]')).not.toBeNull()
  expect(root.textContent).toContain(ALPHA.word)
  expect(root.textContent).not.toContain(BETA.word)
  // Its result arrives: the file id takes over, the transcript stays.
  main(result(ALPHA))
  expect(root.textContent).toContain(ALPHA.word)
})

it('a running subagent of a chat restored after a restart attaches that chat when it is opened', () => {
  // A restored chat has no connection until the user acts: the server, which
  // holds the agent's file, cannot send it, and the reader stayed empty.
  tabs.value = [{ id: TAB, label: 'chat', status: 'disconnected', createdAt: '2026-12-10', dormant: true }] as typeof tabs.value
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.call)
  expect(bridge.warmSession).toHaveBeenCalledWith(TAB)
})

it('opening an agent of a connected chat does not reconnect it', () => {
  tabs.value = [{ id: TAB, label: 'chat', status: 'connected', createdAt: '2026-12-10' }] as typeof tabs.value
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  expect(bridge.warmSession).not.toHaveBeenCalled()
})
it('draws a child spawned by another child under it, with the model its journal names', () => {
  // Live 1.0.179: a teammate spawned an unnamed child; the panel had no row for it.
  main(spawn, result(ALPHA))
  const nested = { type: 'assistant', uuid: 'n1', message: { role: 'assistant', model: 'claude-haiku-5-5', content: [
    { type: 'tool_use', id: 'toolu_nested', name: 'Agent', input: { description: 'Reply with ZETA', subagent_type: 'general-purpose', prompt: 'x' } },
  ] } }
  const done = { type: 'user', uuid: 'n2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_nested', content: 'ZETA\nagentId: a5965bac9c3a08a76' }] },
    toolUseResult: { status: 'completed', agentId: 'a5965bac9c3a08a76', resolvedModel: 'claude-haiku-5-5' } }
  act(() => { childEntriesArrived(TAB, 'general-purpose', [nested, done], `agent-${ALPHA.id}`) })
  draw()
  click('Completed')
  const rows = [...root.querySelectorAll('button')].map((b) => b.getAttribute('title') ?? '').filter(Boolean)
  const parent = rows.findIndex((t) => t.startsWith('Sleep then reply ALPHA'))
  expect(rows[parent]).toContain('claude-haiku-5-5')
  expect(rows[parent + 1]).toBe('Reply with ZETA · general-purpose · claude-haiku-5-5 — done')
  const child = [...root.querySelectorAll('button')].find((b) => b.getAttribute('title')?.startsWith('Reply with ZETA'))!
  expect(child.className).toContain('nested')
})
