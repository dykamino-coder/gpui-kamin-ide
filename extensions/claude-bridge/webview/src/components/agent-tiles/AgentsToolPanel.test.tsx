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

const bridge = vi.hoisted(() => ({ selectSubagent: vi.fn(), warmSession: vi.fn(), downloadJsonl: vi.fn(), onJsonlDownloadProgress: () => () => {} }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { AgentsToolPanel } from './AgentsToolPanel'
import { parseAgentEntries } from '../../hooks/useAgentTree'
import { ingestAgentEntries, subagentTileState, tabAgentHistory, tabAgentTrees } from '../../signals/agents'
import { activeTabId, tabs } from '../../signals/tabs'
import { projectForTools } from '../../../shared/tools-projection'
import { ALPHA, BETA, result, spawn, transcript } from './agents-panel-fixture'

const TAB = 'tab-agents'
let root: HTMLDivElement

beforeEach(() => {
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
})

/** The main transcript as a tools panel gets it. */
const main = (...records: unknown[]) => act(() => { parseAgentEntries(TAB, projectForTools(records)) })
/** A subagent batch as the server sends it: named by the type, keyed by the file. */
const sub = (agent: typeof ALPHA, stamped = true) =>
  act(() => ingestAgentEntries(TAB, 'general-purpose', transcript(agent, stamped), `agent-${agent.id}`))
const draw = () => act(() => render(<AgentsToolPanel />, root))
const click = (text: string) => {
  const target = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  if (!target) throw new Error(`no button ${text}: ${root.textContent}`)
  act(() => target.click())
}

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

it('a running subagent is opened by its Agent call and shows what it wrote so far', () => {
  main(spawn)
  draw()
  click('Sleep then reply ALPHA')
  expect(bridge.selectSubagent).toHaveBeenLastCalledWith(TAB, ALPHA.call)
  sub(BETA)
  sub(ALPHA)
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