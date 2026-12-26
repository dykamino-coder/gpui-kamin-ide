// Agent trees rebuilt from a replayed history. A replay is collected per
// generation and becomes one tree when it completes: a reader keeps the last
// whole tree until then, and an older or interrupted replay never replaces it.
import { orderEntries } from '../../session/order-entries.js'
import { projectAgentReplayRow } from '../../session/tools-projection.js'
import { readAgentRecords } from './agent-records.js'
import { createAgentTree, type AgentTree } from './agent-tree.js'

interface Staging {
  generation: number
  records: ReturnType<typeof projectAgentReplayRow>[]
  eventsOnly?: boolean
}

/** Most records one replay generation stages. Replay batches arrive newest
 *  first, so what is kept past it is the newest history; the rest is dropped
 *  instead of holding a whole marathon transcript twice. */
export const AGENT_REPLAY_STAGE_MAX = 50_000

export class AgentReplays {
  readonly #staging = new Map<string, Staging>()
  #last = 0

  /** A replay of the chat started. An older unfinished one is abandoned. Returns
   *  the generation to hand back to `finish`. */
  begin(chat: string): number {
    this.#last += 1
    this.#staging.set(chat, { generation: this.#last, records: [] })
    return this.#last
  }

  open(chat: string): boolean {
    return this.#staging.has(chat)
  }

  /** Collects a replay batch (or a live record that lands mid-replay — it belongs
   *  to the same transcript and is ordered with the rest at the end). Returns
   *  false when no replay is open: the caller reads the records live instead. */
  stage(chat: string, records: readonly unknown[]): boolean {
    const staging = this.#staging.get(chat)
    if (!staging) return false
    for (const record of records) {
      if (staging.eventsOnly && staging.records.length === AGENT_REPLAY_STAGE_MAX) break
      const row = projectAgentReplayRow(record)
      if (!row.type && (staging.eventsOnly || staging.records.length === AGENT_REPLAY_STAGE_MAX)) continue
      // Under pressure prefer lifecycle events over ordering-only links. Compact once.
      if (staging.records.length === AGENT_REPLAY_STAGE_MAX) {
        staging.records = staging.records.filter((kept) => kept.type)
        staging.eventsOnly = true
        if (staging.records.length === AGENT_REPLAY_STAGE_MAX) break
      }
      staging.records.push(row)
    }
    return true
  }

  /** The tree of everything staged for `generation`, read into `tree`. Undefined
   *  for a stale generation: a newer replay has started since. */
  finish(chat: string, generation: number, tree: AgentTree = createAgentTree()): AgentTree | undefined {
    const staging = this.#staging.get(chat)
    if (staging?.generation !== generation) return undefined
    this.#staging.delete(chat)
    // Chunks arrive newest first and reading is order-sensitive (a notification
    // before its Agent call only leaves a synthetic record), so order once by
    // the transcript's own keys.
    readAgentRecords(tree, orderEntries(staging.records as Parameters<typeof orderEntries>[0]))
    return tree
  }

  /** Forgets an open replay: the chat closed or its state was reset. */
  abandon(chat: string, generation?: number): void {
    if (generation !== undefined && this.#staging.get(chat)?.generation !== generation) return
    this.#staging.delete(chat)
  }

  /** How many records the chat has staged. */
  staged(chat: string): number {
    return this.#staging.get(chat)?.records.length ?? 0
  }
}
