import { createHash } from 'node:crypto'
import { projectStep, type AntigravityEntry, type StepContext } from './antigravity-step-entries'

/** A preview never advances the durable chain, consumes pending tool calls or
 * claims a final step. Final and growing snapshots share the same message ID. */
export class AntigravityStepStream {
  private releases = new Map<number, () => void>()
  private latest = new Map<number, string>()

  clear(): void {
    for (const index of this.latest.keys()) this.finish(index)
  }
  finish(index: number): void {
    this.releases.get(index)?.()
    this.releases.delete(index)
    this.latest.delete(index)
  }

  project(
    row: Record<string, unknown> & { type: string; status: string },
    ctx: StepContext,
    publish: (
      entry: AntigravityEntry & { __streaming: true; __streamingActiveBlock: number },
      index: number,
    ) => void | (() => void),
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
        const release = publish(
          {
            ...entry,
            uuid: `stream-${entry.uuid}`,
            __streaming: true,
            __streamingActiveBlock: entry.message.content.length - 1,
          },
          ctx.index!,
        )
        if (release) this.releases.set(ctx.index!, release)
      },
    })
  }
}
