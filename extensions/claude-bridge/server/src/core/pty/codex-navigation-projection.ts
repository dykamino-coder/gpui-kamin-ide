import fs from 'node:fs'
import fsp from 'node:fs/promises'
import type { PtySession } from '../types/pty'
import { atomicWrite } from '../codex/navigation-store'
import { type ConversationRef, unifiedLogPath } from '../conversation/conversation-ref'
import { startSegmentPump } from '../conversation/running-segment'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import { lastUuidIn } from '../conversation/log-read'
import { serialized } from '../conversation/write-queue'
import { forgetDigest } from '../engine/transcript-digest'
import { holdConversationSync, scheduleConversationSync } from './conversation-sync'
import { readHandoff } from '../engine/handoff'
import { copyRanges, journalRows, type JournalRange } from './journal-rewrite'
import { forgetGivenRules } from './tool-rules'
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
/** The shortened files wait beside the transcript as whole files. */
interface Prepared {
  discarded?: string[]
  nativeSize: number
  logSize?: number
  /** The first native turn stays, and with it the context delivered there. */
  keepsPrompt: boolean
  affected: number[]
}
/** As servers before 2026-12-24 left it: the shortened files themselves. */
interface PreparedInline {
  prefix: string
  unified?: string
  affected: number[]
}
const ACCOUNTING_SUBTYPES = new Set([
  ENGINE_USAGE_SUBTYPE,
  ENGINE_COST_SUBTYPE,
  ENGINE_CONTEXT_SUBTYPE,
  'codex_turn_request',
  'api_cost',
])
const accounting = (row: Partial<Row>) => row.type === 'system' && ACCOUNTING_SUBTYPES.has(row.subtype ?? '')

/** The mutation's prepared projection survives a crash between the RPC and
 * local publication. Only segments touched by the common chronological cut
 * lose their native continuation; unrelated prefixes keep their identity. */
export class CodexNavigationProjection {
  private readonly prepared: string
  private readonly nativeNext: string
  private readonly logNext: string
  constructor(
    private session: PtySession,
    private native: string,
    private reset: (parent: string | null, turns?: string[]) => void,
  ) {
    this.prepared = `${native}.navigation-projection`
    this.nativeNext = `${this.prepared}.native`
    this.logNext = `${this.prepared}.log`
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

  async prepare(turnId: string): Promise<string[]> {
    const uuids = new Set<string>()
    const discarded = new Set<string>()
    const kept: JournalRange[] = []
    let cut: { at: number; uuid?: string } | undefined
    let keepsPrompt = false
    for await (const { row, start, end } of journalRows<Row>(this.native)) {
      if (row.uuid) uuids.add(row.uuid)
      if (!cut && row.turnId === turnId && row.type === 'user') cut = { at: start, uuid: row.uuid }
      if (!cut) {
        keepsPrompt ||= row.type === 'user'
        continue
      }
      if (row.turnId) discarded.add(row.turnId)
      if (accounting(row)) kept.push({ start, end })
    }
    if (!cut)
      throw new Error('The original turn boundary is absent from the Bridge transcript. History was not changed.')
    await fsp.rm(this.prepared, { force: true })
    const nativeSize = await copyRanges(this.native, this.nativeNext, [{ start: 0, end: cut.at }, ...kept])
    const prepared: Prepared = { nativeSize, keepsPrompt, affected: [], discarded: [...discarded] }
    const ref = this.session.conversation
    if (ref) Object.assign(prepared, await this.prepareLog(ref, cut.uuid, uuids))
    atomicWrite(this.prepared, JSON.stringify(prepared))
    return [...discarded]
  }

  /** The conversation log without the removed turns: Bridge's own rows and the
   *  accounting after the cut stay. */
  private async prepareLog(
    ref: ConversationRef,
    cutUuid: string | undefined,
    native: ReadonlySet<string>,
  ): Promise<Pick<Prepared, 'logSize' | 'affected'>> {
    const log = unifiedLogPath(ref)
    const later: Array<JournalRange & { uuid?: string }> = []
    let boundary: number | undefined
    for await (const { row, start, end } of journalRows<Row>(log)) {
      if (boundary === undefined && cutUuid && row.uuid === cutUuid) boundary = start
      if (boundary !== undefined) later.push({ start, end, uuid: accounting(row) ? undefined : row.uuid })
    }
    if (boundary === undefined)
      throw new Error('The conversation log has not reached this turn. History was not changed.')
    const manifest = loadManifest(ref.dir)
    if (!manifest) throw new Error('Conversation manifest is missing')
    // Rows an engine wrote go; only those this thread did not write are looked
    // up in the files of the other segments.
    const foreign = new Set(later.flatMap(({ uuid }) => (uuid && !native.has(uuid) ? [uuid] : [])))
    const others = new Set(manifest.segments.flatMap(({ pump }) => (pump.file ? [pump.file] : [])))
    others.delete(this.native)
    for (const file of others) {
      if (!foreign.size) break
      if (!fs.existsSync(file)) continue
      for await (const { row } of journalRows<Row>(file)) if (row.uuid) foreign.delete(row.uuid)
    }
    const kept = later.filter(({ uuid }) => !uuid || foreign.has(uuid))
    return {
      logSize: await copyRanges(log, this.logNext, [{ start: 0, end: boundary }, ...kept]),
      // Synchronization cursors and native files can cover several segments
      // of a resumed process. Only chronological ownership defines the cut.
      affected: manifest.segments.flatMap((segment, index) => ((segment.logStart ?? 0) >= boundary ? [index] : [])),
    }
  }

  private async readPrepared(): Promise<Prepared> {
    const prepared = JSON.parse(await fsp.readFile(this.prepared, 'utf8')) as Prepared | PreparedInline
    if (!('prefix' in prepared)) return prepared
    const { prefix, unified, affected } = prepared
    atomicWrite(this.nativeNext, prefix)
    if (unified !== undefined) atomicWrite(this.logNext, unified)
    return {
      nativeSize: Buffer.byteLength(prefix),
      logSize: unified === undefined ? undefined : Buffer.byteLength(unified),
      keepsPrompt: prefix.split('\n').some((line) => !!line && (JSON.parse(line) as Row).type === 'user'),
      affected,
    }
  }

  /** Can be repeated: a file that is in its place already stays there. */
  async apply(): Promise<void> {
    const projection = await this.readPrepared()
    await publish(this.nativeNext, this.native)
    const ref = this.session.conversation
    if (ref) {
      if (projection.logSize === undefined) throw new Error('Prepared conversation projection is missing')
      const log = unifiedLogPath(ref)
      await publish(this.logNext, log)
      UnifiedLog.invalidate(log)
      // Reverting the first native turn also removes its one-shot fallback
      // context. Re-deliver the retained conversation before the next prompt.
      const context = projection.keepsPrompt ? null : await this.retainedContext(ref, log, projection.logSize)
      const manifest = loadManifest(ref.dir)
      if (!manifest) throw new Error('Conversation manifest is missing')
      const active = activeSegment(manifest)
      active.pump = { file: this.native, pos: projection.nativeSize }
      active.syncedTo = projection.logSize
      active.pendingContext = context
      active.nativeDelivery = null
      if (!projection.keepsPrompt) active.contextBytes = Buffer.byteLength(context ?? '')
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
    forgetGivenRules(this.session)
    this.reset(lastUuidIn(this.native), projection.discarded)
    this.session.jsonlWatcher?.historyRewritten?.()
  }

  private async retainedContext(ref: ConversationRef, log: string, to: number): Promise<string | null> {
    const manifest = loadManifest(ref.dir)
    if (!manifest) throw new Error('Conversation manifest is missing')
    const { engine, model } = activeSegment(manifest)
    const engines = manifest.segments.map((segment) => segment.engine)
    const handoff = await readHandoff(log, { conversationId: ref.id, engine, model, target: engine, engines }, { to })
    return handoff?.text ?? null
  }
}

async function publish(next: string, file: string): Promise<void> {
  try {
    await fsp.rename(next, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  forgetDigest(file)
}
