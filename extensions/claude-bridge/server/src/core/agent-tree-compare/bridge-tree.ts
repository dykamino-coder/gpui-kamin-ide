// Bridge's side of the comparison: the child index the page receives (the same
// ChildAgentIndex and root links the paged watcher publishes), with each child's
// calls and answer read from the side chain Bridge wrote for it.
import path from 'node:path'
import { AgentHistoryIndex } from '@kamin/bridge-client/session/agent-history-index'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { ChildAgentIndex } from '../pty/child-agent-index'
import { readJsonl, scanJournal } from './claude-shape'
import type { ChildFacts } from './facts'

export async function bridgeTree(session: string, subagents: string): Promise<ChildFacts[]> {
  const root = new AgentHistoryIndex()
  for (const row of readJsonl(session)) root.add(row as unknown as JsonlEntry)
  const index = new ChildAgentIndex()
  // Each scan reads a bounded slice; a few cover any fixture or live session.
  for (let i = 0; i < 64 && (await index.scan([subagents])); i++);
  return index.records(root.links()).map((record) => {
    const own = scanJournal(readJsonl(path.join(subagents, `agent-${record.id}.jsonl`)))
    return {
      id: record.id,
      parent: record.parent,
      type: record.type,
      model: record.model,
      calls: own.calls,
      result: own.result,
      state: record.state === 'unknown' ? undefined : record.state,
    }
  })
}
