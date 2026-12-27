// A ChatGPT subagent's transcript, where the transcript watcher already finds
// Claude's: `<thread transcript dir>/<threadId>/subagents/agent-<child>.jsonl`
// with its `.meta.json`. Entries are the same projection as the chat's, marked
// as the subagent's side chain, so the Agents panel shows them as it shows a
// Claude subagent, opened from the Agent card by `agent_id`.
import { randomUUID } from 'node:crypto'
import { readIfPresent } from '../utils/file-state'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from './transcript'
import type { CodexHost } from './codex-host'
import { ChildRepairs, history, type ChildRepair } from './subagent-history'
import { noteLiveWrite, watchLiveWrites } from './subagent-writes'
import { JournalFile } from './journal-file'
import { warnLog } from '../logging'

interface Subagent {
  projector: CodexTranscriptProjector
  rows: JournalFile
  described: boolean
  stalled?: Map<string, string | undefined>
  model?: string | null
  role?: string | null
}

// A live writer supersedes an in-flight replay, even in another session.
const restoring = new Map<string, symbol>()

function output(projector: CodexTranscriptProjector, agentId: string, event: AgentEvent): object[] {
  const side = { isSidechain: true, agentId }
  const rows: object[] = projector.project(event).map((entry) => ({ ...entry, ...side }))
  if (event.kind === 'session.started')
    rows.unshift({
      type: 'system',
      subtype: 'session_started',
      model: event.model,
      timestamp: new Date(event.at).toISOString(),
      ...side,
    })
  if (event.kind === 'session.exited' && (event.reason === 'finished' || event.reason === 'closed'))
    rows.push({ type: 'system', subtype: 'session_exited', timestamp: new Date(event.at).toISOString(), ...side })
  return rows
}

function complete(file: string, agentId: string): boolean {
  const fd = readIfPresent(() => fs.openSync(file, 'r'))
  if (fd === undefined) return false
  try {
    const size = fs.fstatSync(fd).size
    if (!size) return false
    const tail = Buffer.alloc(Math.min(size, 1024))
    if (fs.readSync(fd, tail, 0, tail.length, size - tail.length) !== tail.length)
      throw new Error('Short read of Codex subagent transcript')
    if (tail.at(-1) !== 10) return false
    const start = tail.lastIndexOf(10, tail.length - 2) + 1
    if (start === 0 && size > tail.length) return false
    try {
      const last = JSON.parse(tail.toString('utf8', start))
      return last?.agentId === agentId && last.type === 'system' && last.subtype === 'session_exited'
    } catch {
      return false
    }
  } finally {
    fs.closeSync(fd)
  }
}

function version(file: string) {
  const st = readIfPresent(() => fs.statSync(file))
  return st && [st.ino, st.size, st.ctimeMs, st.mtimeMs].join(':')
}

export class CodexSubagentTranscripts {
  private readonly agents = new Map<string, Subagent>()
  private readonly repairs?: ChildRepairs

  /** Parent thread file. Each live writer stays with its original thread. */
  constructor(
    private readonly transcript: () => string,
    private readonly cwd?: string,
    /** Aborted when the chat is over. */
    readonly over?: AbortSignal,
    host?: () => CodexHost,
  ) {
    if (host && over)
      this.repairs = new ChildRepairs(host, transcript(), over, (source, child) => this.recover(source, child))
  }

  private file(agentId: string): string | undefined {
    if (!/^[\w-]{1,128}$/.test(agentId)) return undefined
    const file = this.transcript()
    return path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents', `agent-${agentId}.jsonl`)
  }

  watchLive() {
    return watchLiveWrites(this.transcript(), this.over)
  }

  /** Only an exit actually written to disk confirms completion. */
  has(agentId: string): boolean {
    const file = this.file(agentId)
    return !file || complete(file, agentId)
  }

  /** Stage pages beside the old file. Never expose a partial replay to the watcher. */
  async restore(
    agentId: string,
    events: AsyncIterable<AgentEvent>,
    role?: string | null,
    originals?: Map<string, string | undefined>,
    resume?: (projector: CodexTranscriptProjector) => void,
  ): Promise<boolean> {
    const file = this.file(agentId)
    if (!file || restoring.has(file) || this.over?.aborted) return false
    const prior = version(file)
    if (originals?.has(file) && originals.get(file) !== prior) return false
    originals?.set(file, prior)
    const tmp = file + '.' + randomUUID() + '.tmp'
    const ticket = Symbol()
    const active = () => restoring.get(file) === ticket && !this.over?.aborted
    restoring.set(file, ticket)
    let created = false
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      const handle = await fs.promises.open(tmp, 'wx', 0o600)
      created = true
      const projector = new CodexTranscriptProjector(this.cwd)
      try {
        let batch = ''
        let bytes = 0
        let deadline = performance.now() + 8
        for await (const event of events) {
          if (!active()) return false
          const rows = output(projector, agentId, event)
          for (const row of rows) {
            const line = JSON.stringify(row) + '\n'
            batch += line
            bytes += Buffer.byteLength(line)
          }
          if (bytes >= 65536 || performance.now() >= deadline) {
            await handle.writeFile(batch)
            batch = ''
            bytes = 0
            deadline = performance.now() + 8
          }
        }
        if (batch) await handle.writeFile(batch)
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (!active() || prior !== version(file)) return false
      if (!resume && !complete(tmp, agentId)) throw new Error('Incomplete Codex subagent replay')
      if (!describe(file, role)) throw new Error('Missing Codex subagent metadata')
      fs.renameSync(tmp, file)
      created = false
      if (resume) noteLiveWrite(this.transcript(), agentId, this.repairs)
      resume?.(projector)
      return true
    } finally {
      if (restoring.get(file) === ticket) restoring.delete(file)
      if (created) await fs.promises.rm(tmp, { force: true })
    }
  }

  /** The role the child was spawned with is its agent type. */
  write(agentId: string, event: AgentEvent, agentType?: string | null): void {
    const file = this.file(agentId)
    if (!file || this.over?.aborted) return
    restoring.delete(file)
    let agent = this.agents.get(agentId)
    if (!agent) {
      agent = this.writer(file, agentId)
      this.agents.set(agentId, agent)
    }
    agent.role ||= agentType
    if (event.kind === 'session.started') agent.model = event.model
    if (!agent.stalled) {
      agent.described ||= describe(file, agent.role)
      const rows = output(agent.projector, agentId, event)
      // Only a standalone writer without RPC needs its first refused batch kept.
      const saved = !rows.length || (this.repairs ? agent.rows.tryAppend(rows) : agent.rows.append(rows) === true)
      if (!agent.described || !saved) {
        agent.stalled = new Map()
        // Another session can take over even before the first retry.
        try {
          agent.stalled.set(file, version(file))
        } catch {
          // If stat also failed, restore records the first readable version.
        }
      }
    }
    if (event.kind === 'session.exited') {
      this.agents.delete(agentId)
      if (event.reason !== 'finished' && event.reason !== 'closed') return this.repairs?.forget(agentId)
    }
    if (agent.stalled)
      this.repairs?.request({ id: agentId, agentRole: agent.role, model: agent.model, originals: agent.stalled })
  }

  private writer(file: string, agentId: string, projector = new CodexTranscriptProjector(this.cwd)): Subagent {
    const rows = new JournalFile(file, {
      over: this.over,
      written: () => noteLiveWrite(this.transcript(), agentId, this.repairs),
      refused: (error) => warnLog('codex subagent transcript append failed', { agentId, error: String(error) }),
      lost: (count) => warnLog('codex subagent transcript rows lost', { agentId, rows: count }),
    })
    return { projector, rows, described: false }
  }

  private async recover(host: CodexHost, child: ChildRepair): Promise<void> {
    const agent = this.agents.get(child.id)
    const file = this.file(child.id)
    if (!file || (agent ? !agent.stalled : this.has(child.id))) return
    // Resume from the replay's parent uuid, with a fresh writer. The old
    // writer can still have a pending truncation for the replaced inode.
    const resume = agent
      ? (projector: CodexTranscriptProjector) => {
          this.agents.set(child.id, {
            ...this.writer(file, child.id, projector),
            described: true,
            role: agent.role,
            model: agent.model,
          })
        }
      : undefined
    const events = history(host, child, this.over, !!agent)
    await this.restore(child.id, events, child.agentRole, child.originals, resume)
  }
}

function describe(file: string, agentType?: string | null): boolean {
  const meta = file.replace(/\.jsonl$/, '.meta.json')
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
      fs.writeFileSync(meta, JSON.stringify({ agentType: agentType || 'subagent', engine: 'codex' }), {
        flag: 'wx',
        mode: 0o600,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    return true
  } catch (error) {
    warnLog('codex subagent not described', { file: path.basename(meta), error: String(error) })
    return false
  }
}
