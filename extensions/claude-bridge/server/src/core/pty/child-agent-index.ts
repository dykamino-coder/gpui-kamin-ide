// The session's child agents at any depth, for the Agents panel, whichever
// transcript the reader has open. Every engine records a child the same way: a
// Claude-shape journal `subagents/agent-<id>.jsonl` beside the chat's, with its
// `.meta.json` (Claude's CLI writes both; the Codex and Antigravity adapters
// project their children into the same layout). The index reads each journal
// once, forward, and keeps a lifecycle projection only: the child's model,
// first timestamp and the AgentHistoryIndex of the agents it spawned. No
// message, tool output or image is held. A new index (a reconnect, a server
// restart) rebuilds the same records from the journals.
import fsp from 'node:fs/promises'
import path from 'node:path'
import { readSubagentMeta } from '../project-sessions/agent-metadata'
import { AgentHistoryIndex, type AgentLink } from '@kamin/bridge-client/session/agent-history-index'
import { readJsonlLines } from './jsonl-lines'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { childJournalModel } from '@kamin/bridge-agent-journal/model'

/** Journals followed per session; older ones beyond it are retired by id. */
export const MAX_CHILD_AGENTS = 256
const MAX_RETIRED = 4096
/** Bytes read per scan over all journals; later scans read the rest. */
export const CHILD_SCAN_BUDGET = 4 * 1024 * 1024
const MAX_DEPTH = 64
const FILE = /^agent-([A-Za-z0-9_-]{1,160})\.jsonl$/
// Only these records can name a model, a spawn, a receipt or an end.
const MARKERS = ['"assistant"', '"model"', 'tool_result', 'task_notification', 'task-notification', 'teammate-message']
const STAMP = /"timestamp":"([^"]{1,40})"/

/** `unknown`: no transcript in view links the child (yet). */
export type ChildAgentState = 'running' | 'completed' | 'failed' | 'stopped' | 'unknown'

export interface ChildAgentRecord {
  /** The journal's id: `agent-<id>.jsonl`, the id the engine reports for the child. */
  id: string
  /** The child whose journal spawned this one; null: the session's own transcript. */
  parent: string | null
  /** The spawning tool call. */
  call?: string
  type?: string
  model?: string
  state: ChildAgentState
  startedAt?: string
  endedAt?: string
  /** Why it ended, when no record of its own says so (its process stopped). */
  endReason?: string
  /** Lifecycle rows of the agents this child spawned (AgentHistoryIndex). */
  rows?: unknown[]
}

/** An agent lives in the engine process that spawned it: one that started
 *  before the session's process can never report again (INC-2026-0186). */
export const PROCESS_ENDED = 'Ended when the engine process that ran it stopped (the chat was reconnected or restarted)'

interface Journal {
  id: string
  offset: number
  /** dev/ino: a replaced file is read again from its start. */
  identity: string
  meta?: { type?: string; call?: string }
  model?: string
  startedAt?: string
  agents: AgentHistoryIndex
  links: AgentLink[]
  rows: unknown[]
}

/** Segment folders followed per session (each engine of a chat writes its own). */
export const MAX_CHILD_DIRS = 64

export class ChildAgentIndex {
  /** By journal path: two segments' folders may name the same id. */
  private journals = new Map<string, Journal>()
  private retired = new Set<string>()
  private dirty = false
  /** `processStartedAt`: when the session's current engine process started (ms). */
  constructor(public processStartedAt?: () => number | undefined) {}

  /** Reads what the journals in `dirs` (every segment of the chat) added since
   *  the last scan, the newest folder first; true when the index changed. */
  async scan(dirs: readonly (string | null)[], live: () => boolean = () => true): Promise<boolean> {
    let changed = false
    const present = new Set<string>()
    let budget = CHILD_SCAN_BUDGET
    const folders = [...new Set(dirs.filter((dir): dir is string => !!dir))].slice(-MAX_CHILD_DIRS).reverse()
    for (const dir of folders) {
      const names = await fsp.readdir(dir).catch(() => [] as string[])
      if (!live()) return this.mark(changed)
      for (const name of names) {
        const id = FILE.exec(name)?.[1]
        if (!id) continue
        const file = path.join(dir, name)
        present.add(file)
        if (budget <= 0 || this.retired.has(file)) continue
        const stat = await fsp.stat(file).catch(() => null)
        if (!live()) return this.mark(changed)
        if (!stat?.isFile()) continue
        const identity = `${stat.dev}/${stat.ino}`
        let journal = this.journals.get(file)
        if (!journal || journal.identity !== identity || stat.size < journal.offset) {
          journal = { id, offset: 0, identity, agents: new AgentHistoryIndex(), links: [], rows: [] }
          this.journals.set(file, journal)
          changed = true
        }
        if (!journal.meta) {
          const meta = await readSubagentMeta(path.join(dir, `agent-${id}.meta.json`))
          if (!live()) return this.mark(changed)
          if (meta) journal.meta = { type: meta.agentType?.slice(0, 128), call: meta.toolUseId }
          journal.model ??= childJournalModel(meta)
          changed ||= !!meta
        }
        if (stat.size > journal.offset) {
          const start = journal.offset
          changed = (await this.read(file, journal, Math.min(stat.size, start + budget), stat.size)) || changed
          budget -= journal.offset - start
        }
        changed = this.bound() || changed
        if (!live()) return this.mark(changed)
      }
    }
    for (const file of this.journals.keys()) if (!present.has(file)) changed = this.journals.delete(file) || changed
    for (const file of this.retired) if (!present.has(file)) this.retired.delete(file)
    return this.mark(changed)
  }

  /** The whole index when it changed since the last take (or `force`), else undefined. */
  take(root: readonly AgentLink[], force = false): ChildAgentRecord[] | undefined {
    if (!this.dirty && !(force && this.journals.size)) return undefined
    this.dirty = false
    return this.records(root)
  }

  /** Parents before their children; `root`: the spawns of the session's own transcript. */
  records(root: readonly AgentLink[]): ChildAgentRecord[] {
    const owners = new Map<string, { owner: string | null; link: AgentLink }>()
    const note = (owner: string | null, links: readonly AgentLink[]) => {
      for (const link of links) {
        if (link.child) owners.set('id:' + link.child, { owner, link })
        owners.set('call:' + link.call, { owner, link })
      }
    }
    note(null, root)
    for (const journal of this.journals.values()) note(journal.id, journal.links)
    const parents = new Map<string, string | null>()
    const records: ChildAgentRecord[] = []
    for (const journal of this.journals.values()) {
      const { id } = journal
      if (parents.has(id)) continue // the same id in two segments: one record
      const call = journal.meta?.call
      const found = owners.get('id:' + id) ?? (call ? owners.get('call:' + call) : undefined)
      const parent = found?.owner && found.owner !== id ? found.owner : null
      parents.set(id, parent)
      const status = found?.link.status
      const since = this.processStartedAt?.()
      const orphan = !status && since !== undefined && !!journal.startedAt && Date.parse(journal.startedAt) < since
      records.push({
        id,
        parent,
        call: call ?? found?.link.call,
        type: journal.meta?.type,
        model: journal.model,
        state: orphan ? 'stopped' : (status ?? (found ? 'running' : 'unknown')),
        startedAt: journal.startedAt,
        endedAt: status ? found?.link.endedAt : undefined,
        ...(orphan && { endReason: PROCESS_ENDED }),
        rows: journal.rows.length ? journal.rows : undefined,
      })
    }
    const depth = (id: string) => {
      let d = 0
      for (let p = parents.get(id); p && d < MAX_DEPTH; p = parents.get(p)) d++
      return d
    }
    const order = new Map(records.map((r) => [r.id, depth(r.id)]))
    return records.sort(
      (a, b) => order.get(a.id)! - order.get(b.id)! || (a.startedAt ?? '').localeCompare(b.startedAt ?? ''),
    )
  }

  private mark(changed: boolean): boolean {
    if (changed) this.dirty = true
    return changed
  }

  /** Keeps the newest journals; a retired one is not read again while its file exists. */
  private bound(): boolean {
    let changed = false
    while (this.journals.size > MAX_CHILD_AGENTS) {
      let oldest: string | undefined
      for (const [id, j] of this.journals)
        if (oldest === undefined || (j.startedAt ?? '') < (this.journals.get(oldest)!.startedAt ?? '')) oldest = id
      this.journals.delete(oldest!)
      if (this.retired.size >= MAX_RETIRED) this.retired.delete(this.retired.values().next().value!)
      this.retired.add(oldest!)
      changed = true
    }
    return changed
  }

  /** Folds complete lines up to `end`; a line longer than the budget is read whole. */
  private async read(file: string, journal: Journal, end: number, size: number): Promise<boolean> {
    let changed = false
    const start = journal.offset
    try {
      for await (const line of readJsonlLines(file, { start, end })) {
        if (!line.terminated) break
        journal.offset = line.end
        journal.startedAt ??= STAMP.exec(line.text)?.[1]
        if (!MARKERS.some((marker) => line.text.includes(marker))) continue
        let entry: JsonlEntry
        try {
          entry = JSON.parse(line.text) as JsonlEntry
        } catch {
          continue
        }
        const model = childJournalModel(entry)
        if (model && model !== journal.model) {
          journal.model = model
          changed = true
        }
        journal.agents.add(entry)
      }
    } catch {
      // Gone or unreadable: the next scan decides.
    }
    if (journal.offset === start && end < size) return this.read(file, journal, size, size)
    const rows = journal.agents.snapshot()
    if (!rows) return changed
    journal.rows = rows
    journal.links = journal.agents.links()
    return true
  }
}
