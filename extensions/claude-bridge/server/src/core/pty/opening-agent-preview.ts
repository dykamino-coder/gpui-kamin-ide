import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { subagentRevision } from './subagent-revision'
import { stat } from 'node:fs/promises'
import type { SessionPlacement } from './session-core'
import { readHistoryPage, HISTORY_PAGE_BYTES } from './jsonl-page'
import { leanEntries } from './jsonl-projection'
import { SubagentFiles } from './subagent-files'
import { readSubagentMeta } from '../project-sessions/agent-metadata'
import { subagentTranscriptPath, subagentTranscriptRoot } from './subagent-transcript-path'

type Send = (frame: ServerMessage) => boolean
type Owner = { file: string; sessionId: string; send: Send; delivered?: { key: string; call?: string; until: number } }

/** The parent page is visible before the CLI accepts input. Preview only the
 * requested child from that placement. The normal selection still reaches
 * the live watcher after startup, including calls without a file id yet. */
export class OpeningAgentPreview {
  private files = new SubagentFiles()
  private owner?: Owner
  private selected?: { owner: Owner; id: string }
  private reading?: Promise<void>

  begin(placement: SessionPlacement, send: Send): void {
    this.stop()
    const file = placement.conversation ? placement.nativeTranscript : placement.transcript
    if (file && !placement.resumeNotFound) this.owner = { file, sessionId: placement.sessionId, send }
  }

  stop(): void {
    this.files.clear()
    this.owner = undefined
    this.selected = undefined
  }

  select(id: string | null): Promise<void> | undefined {
    if (!this.owner) return
    if (typeof id !== 'string' || !id || id.length > 160) {
      this.files.clear()
      this.selected = undefined
      return
    }
    if (this.selected?.id === id) return this.reading
    this.selected = { owner: this.owner, id }
    return (this.reading ??= this.drain())
  }

  private async drain(): Promise<void> {
    try {
      while (this.selected) {
        const request = this.selected
        try {
          await this.preview(request)
        } catch {
          // A missing, changing or unreadable file is retried by the live watcher.
        }
        if (this.selected === request) break
      }
    } finally {
      this.selected = undefined
      this.reading = undefined
    }
  }

  private async preview(request: { owner: Owner; id: string }): Promise<void> {
    const { owner, id } = request
    const call = id.startsWith('toolu_') ? id : undefined
    let agentId = id.startsWith('agent-') ? id : 'agent-' + id
    if (call) {
      const root = await subagentTranscriptRoot(owner.file)
      if (this.selected !== request) return
      if (!root) return
      const base = await this.files.resolve(root, call, () => this.selected === request)
      if (this.selected !== request) return
      if (!base) return
      agentId = base
    }
    const file = await subagentTranscriptPath(owner.file, agentId)
    if (!file || this.selected !== request) return
    const snapshot = await stat(file)
    const { size, ino, dev, mtimeMs, ctimeMs } = snapshot
    if (this.selected !== request) return
    // Remember only the file revision, never the transcript. Retries after
    // a refused send, a new placement or a file change must still read it.
    const key = JSON.stringify([file, size, dev, ino, mtimeMs, ctimeMs])
    if (
      owner.delivered?.key === key &&
      (!call || owner.delivered.call === call) &&
      performance.now() < owner.delivered.until
    )
      return
    const lower = Math.max(0, size - HISTORY_PAGE_BYTES)
    const page = await readHistoryPage(file, size, lower)
    // The bounded read may begin in the middle of a JSON record.
    if (lower && page.nextPos === lower) page.records.shift()
    if (this.selected !== request || !page.records.length) return
    const meta = call ? await readSubagentMeta(file.slice(0, -'.jsonl'.length) + '.meta.json') : null
    if (this.selected !== request) return
    if (call && meta?.toolUseId !== call) return
    Object.assign(page.records[0]!, { _agentRev: subagentRevision(snapshot) })
    const sent = owner.send({
      type: 'jsonl:subagent-entries',
      sessionId: owner.sessionId,
      agentName: meta?.agentType ?? agentId,
      agentId,
      entries: leanEntries(call ? page.records.map((row) => ({ ...row, _toolUseId: call })) : page.records),
    })
    if (sent) owner.delivered = { key, call, until: performance.now() + 1000 }
  }
}
