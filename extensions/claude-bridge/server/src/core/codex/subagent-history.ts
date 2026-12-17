// The subagents a resumed ChatGPT conversation spawned in earlier runs. codex
// keeps each as a thread of its own (refs codex app-server-protocol v2
// Thread.parentThreadId, agentRole; thread/list.ancestorThreadId). Those Bridge
// followed live already have their transcripts beside the thread's; the others
// (a run before Bridge followed subagents, a transcript lost with its server)
// are read from codex and written there as finished agents. Reading never
// resumes a subagent: no thread/resume, no turn.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexHost } from './codex-host'
import { CodexEventNormalizer } from './normalize'
import type { CodexSubagentTranscripts } from './subagent-transcripts'
import { MAX_SUBAGENTS } from './codex-subagents'
import { warnLog } from '../logging'

/** Items read back per subagent; a longer one keeps its beginning. */
export const MAX_RESTORED_ITEMS = 2_000
const PAGE = 200

interface ChildThread {
  id: string
  agentRole?: string | null
  /** The thread's model as codex last recorded it. */
  model?: string | null
  updatedAt?: number
  createdAt?: number
}

interface Page<T> {
  data: T[]
  nextCursor?: string | null
}

async function children(host: CodexHost, threadId: string): Promise<ChildThread[]> {
  const found: ChildThread[] = []
  let cursor: string | null | undefined
  do {
    const page = await host.rpc.request<Page<ChildThread>>('thread/list', {
      ancestorThreadId: threadId,
      // Without a source filter codex lists interactive threads only.
      sourceKinds: ['subAgentThreadSpawn'],
      sortKey: 'created_at',
      sortDirection: 'asc',
      limit: MAX_SUBAGENTS,
      ...(cursor ? { cursor } : {}),
    })
    found.push(...page.data.filter((thread) => typeof thread?.id === 'string'))
    cursor = page.nextCursor
  } while (cursor && found.length < MAX_SUBAGENTS)
  return found.slice(0, MAX_SUBAGENTS)
}

async function restore(host: CodexHost, child: ChildThread, transcripts: CodexSubagentTranscripts): Promise<void> {
  const normalizer = new CodexEventNormalizer()
  const seconds = child.updatedAt ?? child.createdAt
  const at = typeof seconds === 'number' ? seconds * 1000 : Date.now()
  const model = typeof child.model === 'string' && child.model ? child.model : null
  const events: AgentEvent[] = model
    ? [{ kind: 'session.started', threadId: child.id, at, engine: 'codex', model, resumed: true }]
    : []
  let cursor: string | null | undefined
  let read = 0
  do {
    const page = await host.rpc.request<Page<{ turnId: string; item: unknown }>>('thread/items/list', {
      threadId: child.id,
      sortDirection: 'asc',
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    })
    for (const row of page.data.slice(0, MAX_RESTORED_ITEMS - read))
      events.push(
        ...normalizer.normalize('item/completed', { threadId: child.id, turnId: row.turnId, item: row.item }, at),
      )
    read += page.data.length
    cursor = page.nextCursor
  } while (cursor && read < MAX_RESTORED_ITEMS)
  if (read >= MAX_RESTORED_ITEMS) warnLog('Codex subagent history cut', { threadId: child.id, items: read })
  // Written once read whole: a failed read leaves no partial transcript that
  // would count as restored.
  events.push({ kind: 'session.exited', threadId: child.id, at, code: null, signal: null, reason: 'finished' })
  for (const event of events) transcripts.write(child.id, event, child.agentRole)
}

/** Writes the transcripts the thread's earlier subagents are missing; returns
 *  how many it wrote. `live`: subagents this session follows now. A codex
 *  without the listing (or a failed read) leaves the conversation as it is. */
export async function restoreSubagentHistory(
  host: CodexHost,
  threadId: string,
  transcripts: CodexSubagentTranscripts,
  live: readonly string[] = [],
): Promise<number> {
  let restored = 0
  try {
    for (const child of await children(host, threadId)) {
      if (live.includes(child.id) || transcripts.has(child.id)) continue
      await restore(host, child, transcripts)
      restored++
    }
  } catch (error) {
    warnLog('Codex subagents of the resumed conversation not shown', { threadId, error: String(error) })
  }
  return restored
}
