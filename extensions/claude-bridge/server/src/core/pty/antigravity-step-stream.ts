import fs from 'node:fs'
import { commitSteps } from './antigravity-step-commit'
import type { StepLedger } from './antigravity-step-ledger'
import type { Cursor } from './antigravity-cursor'
import { shownText, type ShownMessage } from './switch-shown'
import { createHash } from 'node:crypto'
import { projectStep, type AntigravityEntry, type StepContext } from './antigravity-step-entries'

/** A preview never advances the durable chain, consumes pending tool calls or
 * claims a final step. Final and growing snapshots share the same message ID. */
export class AntigravityStepStream {
  private readonly ids = new Map<number, string>()
  private releases = new Map<number, () => void>()
  private latest = new Map<number, string>()

  clear(): void {
    for (const index of this.latest.keys()) this.finish(index)
  }
  finish(index: number): void {
    this.releases.get(index)?.()
    this.releases.delete(index)
    this.latest.delete(index)
    this.ids.delete(index)
  }

  // Only after the native process exited and its last steps were drained.
  // A final step retires its preview in finish(). For a planner response
  // still GENERATING, keep only its text and commit its index with the row.
  interrupted(
    shown: Map<string, ShownMessage>,
    nativeId: string,
    output: string,
    cursor: Cursor,
    ledger: StepLedger,
  ): AntigravityEntry[] {
    const saved: AntigravityEntry[] = []
    for (const [index, uuid] of this.ids) {
      const answer = shown.get(uuid)
      const text = answer && shownText(answer)
      if (!answer || !text || ledger.get(index)) continue
      const entry: AntigravityEntry = {
        uuid,
        parentUuid: cursor.parent,
        sessionId: nativeId,
        engine: 'antigravity',
        type: 'assistant',
        timestamp: answer.timestamp,
        message: { id: uuid, role: 'assistant', content: [{ type: 'text', text }] },
      }
      const line = JSON.stringify(entry) + '\n'
      fs.appendFileSync(output, line)
      ledger.set(index, { digest: this.latest.get(index)!, parent: cursor.parent })
      cursor.parent = uuid
      cursor.output += Buffer.byteLength(line)
      saved.push(entry)
    }
    if (saved.length) commitSteps(output, cursor, ledger)
    return saved
  }

  project(
    row: Record<string, unknown> & { type: string; status: string },
    ctx: StepContext,
    publish: (entry: AntigravityEntry & { __streaming: true; __streamingActiveBlock: number }) => void | (() => void),
  ): void {
    if (ctx.index === null || row.type !== 'PLANNER_RESPONSE') return
    const digest = createHash('sha256').update(JSON.stringify(row)).digest('hex')
    if (this.latest.get(ctx.index) === digest) return
    this.latest.set(ctx.index, digest)
    projectStep(row, {
      ...ctx,
      calls: [...ctx.calls],
      gaps: [...ctx.gaps],
      turnNote: () => {},
      turnStarted: () => {},
      write: (entry) => {
        if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) return
        this.ids.set(ctx.index!, entry.uuid)
        const release = publish({
          ...entry,
          uuid: `stream-${entry.uuid}`,
          __streaming: true,
          __streamingActiveBlock: entry.message.content.length - 1,
        })
        if (release) this.releases.set(ctx.index!, release)
      },
    })
  }
}
