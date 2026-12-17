import fs from 'node:fs'
import type { PtySession } from '../types/pty'
import { atomicWrite } from '../codex/navigation-store'
import { startSegmentPump, unifiedLogPath } from '../conversation/conversation'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { lastUuidIn, UnifiedLog } from '../conversation/unified-log'
import { serialized } from '../conversation/continuation'
import { forgetDigest } from '../engine/transcript-digest'
import { holdConversationSync, scheduleConversationSync } from './conversation-sync'
import { buildHandoff } from '../engine/handoff'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  ENGINE_CONTEXT_SUBTYPE,
  ENGINE_COST_SUBTYPE,
  ENGINE_USAGE_SUBTYPE,
} from '@kamin/bridge-contracts/engine-accounting'

interface Row {
  uuid?: string
  turnId?: string
  type?: string
  subtype?: string
}
function rows(file: string): Array<{ line: string; entry: Row }> {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ line, entry: JSON.parse(line) }))
}
const ACCOUNTING_SUBTYPES = new Set([
  ENGINE_USAGE_SUBTYPE,
  ENGINE_COST_SUBTYPE,
  ENGINE_CONTEXT_SUBTYPE,
  'codex_turn_request',
  'api_cost',
])
const accounting = (row: Row) => row.type === 'system' && ACCOUNTING_SUBTYPES.has(row.subtype ?? '')
const encode = (items: Array<{ line: string }>) => items.map((row) => `${row.line}\n`).join('')

/** The mutation's prepared projection survives a crash between the RPC and
 * local publication. Only segments touched by the common chronological cut
 * lose their native continuation; unrelated prefixes keep their identity. */
export class CodexNavigationProjection {
  private readonly prepared: string
  constructor(
    private session: PtySession,
    private native: string,
    private reset: (parent: string | null) => void,
  ) {
    this.prepared = `${native}.navigation-projection`
  }

  async hold(): Promise<() => void> {
    const ref = this.session.conversation
    const release = ref ? holdConversationSync(ref) : () => {}
    try {
      if (ref) await serialized(ref.id, async () => {})
      this.session.segmentPump?.stop()
      this.session.segmentPump = undefined
    } catch (error) {
      release()
      throw error
    }
    return () => {
      if (ref) this.session.segmentPump = startSegmentPump(ref, () => scheduleConversationSync(ref)) ?? undefined
      release()
    }
  }

  prepare(turnId: string): string[] {
    const native = rows(this.native)
    const cut = native.findIndex((row) => row.entry.turnId === turnId && row.entry.type === 'user')
    if (cut < 0)
      throw new Error('The original turn boundary is absent from the Bridge transcript. History was not changed.')
    const prefix = encode([...native.slice(0, cut), ...native.slice(cut).filter((row) => accounting(row.entry))])
    const ref = this.session.conversation
    let unified: string | undefined
    let boundary: number | undefined
    let affected: number[] = []
    if (ref) {
      const log = rows(unifiedLogPath(ref))
      const at = log.findIndex((row) => row.entry.uuid === native[cut]!.entry.uuid)
      if (at < 0) throw new Error('The conversation log has not reached this turn. History was not changed.')
      boundary = Buffer.byteLength(encode(log.slice(0, at)))
      const manifest = loadManifest(ref.dir)
      if (!manifest) throw new Error('Conversation manifest is missing')
      const sources = manifest.segments.map((segment) =>
        segment.pump.file && fs.existsSync(segment.pump.file) ? rows(segment.pump.file) : [],
      )
      const nativeIds = new Set([...native, ...sources.flat()].map((row) => row.entry.uuid).filter(Boolean))
      // Synchronization cursors and native files can cover several segments
      // of a resumed process. Only chronological ownership defines the cut.
      affected = manifest.segments.flatMap((segment, index) => ((segment.logStart ?? 0) >= boundary! ? [index] : []))
      unified = encode([
        ...log.slice(0, at),
        ...log.slice(at).filter((row) => accounting(row.entry) || !nativeIds.has(row.entry.uuid)),
      ])
    }
    atomicWrite(this.prepared, JSON.stringify({ prefix, unified, boundary, affected }))
    return [
      ...new Set(
        native
          .slice(cut)
          .map((row) => row.entry.turnId)
          .filter((id): id is string => !!id),
      ),
    ]
  }

  apply(): void {
    const projection = JSON.parse(fs.readFileSync(this.prepared, 'utf8')) as {
      prefix: string
      unified?: string
      boundary?: number
      affected: number[]
    }
    atomicWrite(this.native, projection.prefix)
    forgetDigest(this.native)
    const ref = this.session.conversation
    if (ref) {
      if (projection.unified === undefined) throw new Error('Prepared conversation projection is missing')
      const log = unifiedLogPath(ref)
      atomicWrite(log, projection.unified)
      UnifiedLog.invalidate(log)
      forgetDigest(log)
      const manifest = loadManifest(ref.dir)
      if (!manifest) throw new Error('Conversation manifest is missing')
      const active = activeSegment(manifest)
      active.pump = { file: this.native, pos: Buffer.byteLength(projection.prefix) }
      active.syncedTo = Buffer.byteLength(projection.unified)
      active.pendingContext = null
      active.nativeDelivery = null
      // Reverting the first native turn also removes its one-shot fallback
      // context. Re-deliver the retained conversation before the next prompt.
      if (!rows(this.native).some((row) => row.entry.type === 'user')) {
        active.pendingContext =
          buildHandoff(
            rows(log).map((row) => row.entry as JsonlEntry),
            {
              conversationId: ref.id,
              engine: active.engine,
              model: active.model,
              target: active.engine,
              engines: manifest.segments.map((segment) => segment.engine),
            },
          )?.text ?? null
        active.contextBytes = Buffer.byteLength(active.pendingContext ?? '')
      }
      for (const index of projection.affected) {
        const segment = manifest.segments[index]!
        if (segment === active) continue
        segment.nativeId = null
        segment.syncedTo = 0
        segment.nativeDelivery = null
        segment.pump = { file: null, pos: 0 }
      }
      saveManifest(manifest)
    }
    this.reset(lastUuidIn(this.native))
    this.session.jsonlWatcher?.historyRewritten?.()
  }
}
