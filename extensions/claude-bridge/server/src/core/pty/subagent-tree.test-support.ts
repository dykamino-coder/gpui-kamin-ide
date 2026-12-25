// The Agents panel's child index as the page receives it, for end-to-end tests
// that start at an engine's native child-agent records: a paged watcher over
// the session's journal and its subagents folder, as the page is fed.
import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import type { JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import type { ChildAgentRecord } from './child-agent-index'
import type { SegmentIndex } from './segment-index'

/** One child, named by its type: ids differ per engine, the tree must not. */
export interface TreeRow {
  type: string
  parent: string | null
  model: string | undefined
  state: string
  /** The prompt of the call that spawned it. */
  task: unknown
}

export interface AgentTree {
  rows: TreeRow[]
  records: ChildAgentRecord[]
}

function spawnCalls(file: string): Map<string, unknown> {
  const calls = new Map<string, unknown>()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue
    const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content
    if (!Array.isArray(content)) continue
    for (const block of content as Array<{ type?: string; name?: string; id?: string; input?: { prompt?: unknown } }>)
      if (block.type === 'tool_use' && block.name === 'Agent' && block.id) calls.set(block.id, block.input?.prompt)
  }
  return calls
}

/** The child index the page gets for `file`, and the tree it forms. Each child
 *  must name a call that its own parent's journal holds. */
export async function agentTree(file: string, subagents: string, children = 3): Promise<AgentTree> {
  const statuses: JsonlStatus[] = []
  const watcher = new JsonlWatcher(
    Date.now(),
    () => true,
    (s) => statuses.push(s),
    undefined,
    undefined,
    undefined,
    () => true,
    undefined,
    undefined,
    undefined,
    { mode: 'paged' },
  )
  try {
    Object.assign(partsOf(watcher).at, { filePath: file, slugDir: path.dirname(file) })
    watcher.subagentsDirOf = () => subagents
    watcher.childDirsOf = () => [subagents]
    watcher.replayAll({ mode: 'paged' })
    await expect.poll(() => statuses.some((s) => s.segmentIndex)).toBe(true)
    await watcher.scanSubagents()
    // The index is announced debounced: wait for the one that holds every child.
    const latest = () =>
      statuses
        .map((s) => (s.segmentIndex as SegmentIndex | undefined)?.childAgents)
        .filter((r): r is ChildAgentRecord[] => !!r)
        .at(-1) ?? []
    for (let waited = 0; waited < 3000; waited += 20) {
      const now = latest()
      if (now.length >= children && now.every((r) => r.type && r.state !== 'running')) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const records = latest()
    const byId = new Map(records.map((r) => [r.id, r]))
    const tasks = new Map<string, unknown>()
    for (const record of records) {
      const owner = record.parent === null ? file : path.join(subagents, `agent-${record.parent}.jsonl`)
      const calls = spawnCalls(owner)
      expect([...calls.keys()], `${record.type} names a call of its parent`).toContain(record.call)
      tasks.set(record.id, calls.get(record.call!))
    }
    expect(new Set(records.map((r) => r.call)).size, 'one call per child').toBe(records.length)
    const rows = records
      .map((r) => ({
        type: r.type ?? '',
        parent: r.parent === null ? null : (byId.get(r.parent)?.type ?? `missing ${r.parent}`),
        model: r.model,
        state: r.state,
        task: tasks.get(r.id),
      }))
      .sort((a, b) => a.type.localeCompare(b.type))
    return { rows, records }
  } finally {
    watcher.stop()
  }
}

/** The scenario every engine runs: two children with distinct tasks, and the
 *  second starts a nested child. All three end completed. */
export const expectedTree = (models: { reader: string; writer: string; nested: string }): TreeRow[] => [
  { type: 'nested', parent: 'writer', model: models.nested, state: 'completed', task: 'Check the wording' },
  { type: 'reader', parent: null, model: models.reader, state: 'completed', task: 'Read the README' },
  { type: 'writer', parent: null, model: models.writer, state: 'completed', task: 'Write the summary' },
]
