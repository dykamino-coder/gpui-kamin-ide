// A ChatGPT subagent's transcript, where the transcript watcher already finds
// Claude's: `<thread transcript dir>/<threadId>/subagents/agent-<child>.jsonl`
// with its `.meta.json`. Entries are the same projection as the chat's, marked
// as the subagent's side chain, so the Agents panel shows them as it shows a
// Claude subagent, opened from the Agent card by `agent_id`.
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from './transcript'
import { JournalFile } from './journal-file'
import { warnLog } from '../logging'

interface Subagent {
  projector: CodexTranscriptProjector
  rows: JournalFile
  described: boolean
}

export class CodexSubagentTranscripts {
  private readonly agents = new Map<string, Subagent>()

  /** `transcript()`: the parent thread's transcript file (changes on /clear). */
  constructor(
    private readonly transcript: () => string,
    private readonly cwd?: string,
    /** Aborted when the chat is over. */
    private readonly over?: AbortSignal,
  ) {}

  private file(agentId: string): string | undefined {
    if (!/^[\w-]{1,128}$/.test(agentId)) return undefined
    const file = this.transcript()
    return path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents', `agent-${agentId}.jsonl`)
  }

  /** The subagent already has a transcript (followed live, or restored). */
  has(agentId: string): boolean {
    const file = this.file(agentId)
    return !file || fs.existsSync(file)
  }

  /** `agentType`: the codex role the subagent was spawned with, shown as a
   *  Claude subagent's type is. */
  write(agentId: string, event: AgentEvent, agentType?: string | null): void {
    const file = this.file(agentId)
    if (!file) return
    let agent = this.agents.get(agentId)
    if (!agent) {
      const projector = new CodexTranscriptProjector(this.cwd)
      const rows = new JournalFile(file, {
        over: this.over,
        refused: (error) => warnLog('codex subagent transcript append failed', { agentId, error: String(error) }),
        lost: (count) => warnLog('codex subagent transcript rows lost', { agentId, rows: count }),
      })
      agent = { projector, rows, described: false }
      this.agents.set(agentId, agent)
    }
    agent.described ||= describe(file, agentType)
    const side = { isSidechain: true, agentId }
    const rows: object[] = agent.projector.project(event).map((entry) => ({ ...entry, ...side }))
    if (event.kind === 'session.started')
      rows.unshift({
        type: 'system',
        subtype: 'session_started',
        model: event.model,
        timestamp: new Date(event.at).toISOString(),
        ...side,
      })
    if (rows.length) void agent.rows.append(rows)
    // A finished subagent keeps its file; its projector is not needed any more.
    if (event.kind === 'session.exited') this.agents.delete(agentId)
  }
}

function describe(file: string, agentType?: string | null): boolean {
  const meta = file.replace(/\.jsonl$/, '.meta.json')
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    if (!fs.existsSync(meta))
      fs.writeFileSync(meta, JSON.stringify({ agentType: agentType || 'subagent', engine: 'codex' }), { mode: 0o600 })
    return true
  } catch (error) {
    warnLog('codex subagent not described', { file: path.basename(meta), error: String(error) })
    return false
  }
}
