// A ChatGPT subagent's transcript, where the transcript watcher already finds
// Claude's: `<thread transcript dir>/<threadId>/subagents/agent-<child>.jsonl`
// with its `.meta.json`. Entries are the same projection as the chat's, marked
// as the subagent's side chain, so the Agents panel shows them as it shows a
// Claude subagent, opened from the Agent card by `agent_id`.
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from './transcript'
import { warnLog } from '../logging'

export class CodexSubagentTranscripts {
  private readonly projectors = new Map<string, CodexTranscriptProjector>()

  /** `transcript()`: the parent thread's transcript file (changes on /clear). */
  constructor(
    private readonly transcript: () => string,
    private readonly cwd?: string,
  ) {}

  private directory(): string {
    const file = this.transcript()
    return path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents')
  }

  private file(agentId: string): string | undefined {
    return /^[\w-]{1,128}$/.test(agentId) ? path.join(this.directory(), `agent-${agentId}.jsonl`) : undefined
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
    let projector = this.projectors.get(agentId)
    const directory = path.dirname(file)
    try {
      if (!projector) {
        projector = new CodexTranscriptProjector(this.cwd)
        this.projectors.set(agentId, projector)
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
        const meta = file.replace(/\.jsonl$/, '.meta.json')
        if (!fs.existsSync(meta))
          fs.writeFileSync(meta, JSON.stringify({ agentType: agentType || 'subagent', engine: 'codex' }), {
            mode: 0o600,
          })
      }
      const entries = projector.project(event).map((entry) => ({ ...entry, isSidechain: true, agentId }))
      if (event.kind === 'session.started')
        fs.appendFileSync(
          file,
          JSON.stringify({
            type: 'system',
            subtype: 'session_started',
            model: event.model,
            timestamp: new Date(event.at).toISOString(),
            isSidechain: true,
            agentId,
          }) + '\n',
          { mode: 0o600 },
        )
      if (entries.length)
        fs.appendFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''), { mode: 0o600 })
    } catch (error) {
      warnLog('codex subagent transcript append failed', { agentId, error: String(error) })
    }
    // A finished subagent keeps its file; its projector is not needed any more.
    if (event.kind === 'session.exited') this.projectors.delete(agentId)
  }
}
