// The subagents a resumed ChatGPT conversation spawned in earlier runs. codex
// keeps each as a thread of its own (refs codex app-server-protocol v2
// Thread.parentThreadId, agentRole; thread/list.ancestorThreadId). Those Bridge
// followed live already have their transcripts beside the thread's; the others
// (a run before Bridge followed subagents, a transcript lost with its server)
// are read from codex and written there as finished agents. Reading never
// resumes a subagent: no thread/resume, no turn.
import path from 'node:path'
import { watchLiveWrites } from './subagent-writes'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexHost } from './codex-host'
import { CodexEventNormalizer } from './normalize'
import type { CodexSubagentTranscripts } from './subagent-transcripts'
import { MAX_SUBAGENTS } from './codex-subagents'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.codex.subagent-history')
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

async function* childPages(host: CodexHost, threadId: string) {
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
    if (cursor && page.nextCursor === cursor) throw new Error('Repeated Codex child cursor')
    yield page.data.filter((thread) => typeof thread?.id === 'string')
    cursor = page.nextCursor
  } while (cursor)
}

async function children(host: CodexHost, threadId: string): Promise<ChildThread[]> {
  const found: ChildThread[] = []
  for await (const page of childPages(host, threadId)) {
    found.push(...page)
    if (found.length >= MAX_SUBAGENTS) break
  }
  return found.slice(0, MAX_SUBAGENTS)
}

export async function* history(
  host: CodexHost,
  child: ChildThread,
  over?: AbortSignal,
  live = false,
): AsyncGenerator<AgentEvent> {
  const normalizer = new CodexEventNormalizer()
  const seconds = child.updatedAt ?? child.createdAt
  const at = typeof seconds === 'number' ? seconds * 1000 : Date.now()
  const model = typeof child.model === 'string' && child.model ? child.model : null
  if (model) yield { kind: 'session.started', threadId: child.id, at, engine: 'codex', model, resumed: true }
  let cursor: string | null | undefined
  do {
    const page = await host.rpc.request<Page<{ turnId: string; item: unknown }>>('thread/items/list', {
      threadId: child.id,
      sortDirection: 'asc',
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    })
    if (cursor && page.nextCursor === cursor) throw new Error('Repeated Codex item cursor')
    for (const row of page.data)
      yield* normalizer.normalize('item/completed', { threadId: child.id, turnId: row.turnId, item: row.item }, at)
    cursor = page.nextCursor
  } while (cursor && !over?.aborted)
  if (!live && !over?.aborted)
    yield { kind: 'session.exited', threadId: child.id, at, code: null, signal: null, reason: 'finished' }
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
  const { over } = transcripts
  const writes = transcripts.watchLive()
  // Retries must compare with the file from the first attempt. A live writer
  // can take over during the backoff, even in a different parent session.
  const originals = new Map<string, string | undefined>()
  async function attempt(remaining: ChildThread[] | undefined, delay: number): Promise<number> {
    if (over?.aborted) return 0
    let list: ChildThread[]
    try {
      list = remaining ?? (await children(host, threadId))
    } catch (error) {
      if (delay === 250) warnLog('Codex child list unavailable', { threadId, error: String(error) })
      if (/requires experimentalApi|method not found/i.test(String(error))) writes.close()
      else schedule(undefined, delay)
      return 0
    }
    let restored = 0
    const retry: ChildThread[] = []
    for (const child of list) {
      if (over?.aborted) break
      try {
        if (live.includes(child.id) || writes.has(child.id) || transcripts.has(child.id)) continue
        if (await transcripts.restore(child.id, history(host, child, over), child.agentRole, originals)) restored++
      } catch (error) {
        if (delay === 250) warnLog('Codex child history incomplete', { threadId: child.id, error: String(error) })
        retry.push(child)
      }
    }
    if (retry.length) schedule(retry, delay)
    else writes.close()
    return restored
  }

  function schedule(retry: ChildThread[] | undefined, delay: number) {
    if (!over || over.aborted) return writes.close()
    retryLater(over, delay, (next) => attempt(retry, next))
  }
  return attempt(undefined, 250)
}

function retryLater(over: AbortSignal, delay: number, run: (next: number) => Promise<unknown>) {
  if (over.aborted) return
  const stop = () => clearTimeout(timer)
  const timer = setTimeout(() => {
    over.removeEventListener('abort', stop)
    void run(Math.min(10_000, delay * 2))
  }, delay)
  timer.unref()
  over.addEventListener('abort', stop, { once: true })
}

export interface ChildRepair extends ChildThread {
  originals: Map<string, string | undefined>
}

/** One retry per parent, however many events the disk refuses. Keep only
 * child identities. If more children finish than we can hold, rediscover
 * them one page at a time instead of growing a queue of closed threads. */
export class ChildRepairs {
  private readonly pending = new Map<string, ChildRepair>()
  private scan = false
  private writes?: ReturnType<typeof watchLiveWrites>
  private busy = false

  constructor(
    private readonly host: () => CodexHost,
    private readonly parent: string,
    private readonly over: AbortSignal,
    private readonly recover: (host: CodexHost, child: ChildRepair) => Promise<void>,
  ) {}

  request(child: ChildRepair): void {
    if (this.over.aborted) return
    if (this.pending.size < MAX_SUBAGENTS || this.pending.has(child.id)) this.pending.set(child.id, child)
    else {
      this.scan = true
      this.writes ??= watchLiveWrites(this.parent, this.over, this)
    }
    if (!this.busy) {
      this.busy = true
      retryLater(this.over, 250, this.run)
    }
  }

  forget(id: string): void {
    this.pending.delete(id)
  }

  private readonly run = async (delay: number): Promise<void> => {
    const threadId = path.basename(this.parent, '.jsonl')
    const scan = this.scan
    this.scan = false
    let failure: unknown
    try {
      const host = this.host()
      const attempt = async (child: ChildRepair, discovered = false) => {
        try {
          await this.recover(host, child)
          if (this.pending.get(child.id) === child) this.pending.delete(child.id)
        } catch (error) {
          // A full volume blocks every writer. One bad thread blocks only itself.
          if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw error
          failure ??= error
          if (discovered && !this.pending.has(child.id)) this.request(child)
        }
      }
      for (const child of [...this.pending.values()]) {
        if (this.over.aborted) return
        if (this.pending.get(child.id) === child) await attempt(child)
      }
      if (scan) {
        for await (const page of childPages(host, threadId)) {
          for (const { id, agentRole, model } of page) {
            if (this.over.aborted) return
            if (!this.pending.has(id) && !this.writes?.has(id))
              await attempt({ id, agentRole, model, originals: new Map() }, true)
          }
        }
      }
    } catch (error) {
      this.scan ||= scan
      failure = error
    } finally {
      if (!this.scan) {
        this.writes?.close()
        this.writes = undefined
      }
      if (failure && delay === 500) warnLog('Codex child replay deferred', { threadId, error: String(failure) })
      this.busy = this.scan || !!this.pending.size
      if (this.busy) retryLater(this.over, delay, this.run)
    }
  }
}
