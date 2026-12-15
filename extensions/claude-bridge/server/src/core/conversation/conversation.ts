// Engine switch inside one chat: the conversation-level steps (manifest.ts).
// Session processes are stopped and started by session-core; everything here
// is file work on the conversation — fast and without any model call, so the
// switch costs no more than starting a chat. An engine that ran in the
// conversation before continues its own native session (continuation.ts).
//
// A switch is two-phase. planSwitch only reads: the new segment and its
// history. The joining engine is started next; only when it runs does
// commitSwitch move the conversation to it (seed the log, write the marker,
// update the manifest). A start that fails leaves the conversation as it was,
// with the leaving engine still running.

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '../../shared/agent-events'
import { engineDisplayName } from '../engine/engines'
import { engineModelName } from '../engine/model-names'
import { nativePortionLimit, type NativeCapacity } from '../engine/native-capacity'
import { buildHandoff, readHandoff, type HandoffSource } from '../engine/handoff'
import { copyDigest, forgetDigest, handoffFromLog } from '../engine/transcript-digest'
import { buildSwitchEntry, readSingleEngineSwitches, type SwitchMarkerEntry } from './switch-record'
import type { SessionConfig } from '../types/pty'
import {
  hasTurns,
  isTurnEntry,
  heldBy,
  lastNativeSegment,
  nativeSerialized,
  opensToWrite,
  prepareDelivery,
  prepareSegmentDelivery,
  readNativeDelta,
  seedNative,
  serialized,
  syncNative,
  syncedEnd,
  wholeTurns,
  type ContinuationFallback,
  type NativeDeliveryTimings,
  type ConversationContinuation,
  type NativeSession,
} from './continuation'
import { nativeTranscriptPath, projectsDir, slugDirOf, transcriptPathOf } from './native-paths'
import { archiveTranscript, dropArchivedTranscript, restoreArchivedTranscript } from '../pty/transcript-archive'
import { infoLog, warnLog } from '../logging'
import {
  activeSegment,
  forgetManifest,
  loadManifest,
  manifestLayout,
  saveManifest,
  replaceManifest,
  type ConversationManifest,
  type ConversationSegment,
} from './manifest'
import { SegmentPump, skippedLinesPath } from './segment-pump'
import { legacyContextReceipts } from './legacy-context'
import {
  UnifiedLog,
  lineCountBefore,
  readLogEntries,
  readLogEntriesWithSwitches,
  seedUnifiedLog,
  wholeLinesEnd,
  type LogItem,
} from './unified-log'

export interface ConversationRef {
  id: string
  dir: string
}

export { nativeTranscriptPath, slugDirOf } from './native-paths'

/** The conversation's unified log (its client-facing transcript). */
export function unifiedLogPath(ref: ConversationRef): string {
  return path.join(slugDirOf(ref.dir), `${ref.id}.jsonl`)
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** How a switch divider names where the chat went: the engine's name of the
 *  model (its catalog, engine/model-names.ts), else the id, else the engine. */
export function engineLabel(engine: AgentEngineId, model: string | null): string {
  return engineModelName(engine, model) ?? model ?? engineDisplayName(engine)
}

/** The chat the switch leaves: its engine and native session. */
export interface SwitchFrom {
  engine: AgentEngineId
  nativeId: string | null
  settingsDir: string
  model: string | null
  /** The effort the leaving engine runs on: its segment keeps it, so a later
   *  switch back to that engine starts on it again. */
  effort?: string | null
  cwd?: string
  /** First switch only: a snapshot with Bridge-preserved interrupted text.
   * The native pump still starts at nativeEnd in the original file. */
  transcript?: { file: string; nativeEnd: number }
}

/** How the joining engine gets the conversation (diagnostics). */
export interface SwitchContinuation {
  /** `resume`: its own earlier native session; `fresh`: a new one. */
  session: 'resume' | 'fresh'
  /** `native`: the driver wrote it into the session; `block`: hidden block
   *  with the first user turn; `none`: nothing to deliver. */
  delivery: 'native' | 'block' | 'none'
  /** Why the delivery is not native (or the session not resumed). */
  reason?: ContinuationFallback
}

export interface SwitchPlan {
  deliveryTimings?: NativeDeliveryTimings
  ref: ConversationRef
  /** The conversation exists already (a later switch). */
  existing: boolean
  from: SwitchFrom
  segment: ConversationSegment
  label: string
  continuation: SwitchContinuation
  sessionsDir: string
  /** Canonical switch entry delivered to the target and committed to the log. */
  switchMarker?: SwitchMarkerEntry
}

function withMarker(items: readonly LogItem[], marker: SwitchMarkerEntry | undefined, at: number): LogItem[] {
  if (!marker || items.some((i) => i.entry.uuid === marker.uuid)) return [...items]
  return [...items, { entry: marker, offset: at, end: at }]
}

/** What the switch asks of the joining engine's driver. */
export interface SwitchDriver {
  /** Whether the engine can continue a native session (absent: it can). */
  resume?: 'native' | 'unsupported'
  continuation?: ConversationContinuation
  nativeCapacity?(model: string | null): Promise<NativeCapacity>
  /** Ready a native session before it is resumed; false: it is gone. */
  prepareSegmentResume?(segment: ConversationSegment, config: SessionConfig): Promise<boolean>
}

function handoffSource(
  id: string,
  manifest: ConversationManifest | null,
  from: SwitchFrom,
  target: AgentEngineId,
): HandoffSource {
  return {
    conversationId: id,
    engine: from.engine,
    model: from.model,
    engines: [...new Set([...(manifest?.segments.map((s) => s.engine) ?? []), from.engine])],
    ...(manifest ? { legacyContexts: legacyContextReceipts(manifest, unifiedLogPath(manifest)) } : {}),
    target,
  }
}

/** A new native session that gets the whole conversation as a hidden block
 *  (`block: false`: the caller delivers it otherwise). */
async function freshSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'existing' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
  options: { block?: boolean; switchMarker?: SwitchMarkerEntry } = {},
): Promise<ConversationSegment> {
  // The first switch reads the chat's transcript, which the log starts as a
  // byte copy of (commitSwitch): its positions are the log's.
  const nativeSource = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  // Taken before the read: what the leaving engine writes from here on is
  // after it, and reaches the new session later (`syncedTo`).
  const syncedTo = wholeLinesEnd(file)
  const source: HandoffSource = {
    ...handoffSource(plan.ref.id, manifest, plan.from, target.engine),
    ...(options.switchMarker ? { switchMarker: options.switchMarker } : {}),
  }
  const handoff =
    options.block === false
      ? null
      : !manifest && readSingleEngineSwitches(nativeSource).length > 0
        ? buildHandoff(
            readLogEntriesWithSwitches(file, 0, syncedTo, nativeSource).map((i) => i.entry),
            source,
          )
        : await handoffFromLog(file, source)
  return {
    engine: target.engine,
    nativeId: null,
    settingsDir: path.join(plan.sessionsDir, randomUUID()),
    model: target.model,
    startedAt: new Date().toISOString(),
    pump: { file: null, pos: 0 },
    pendingContext: handoff?.text ?? null,
    contextBytes: handoff ? Buffer.byteLength(handoff.text) : 0,
    legacyContext: null,
    syncedTo,
  }
}

/** What a switch to `target` will do. It does not touch the conversation (a
 *  failed start changes nothing); it may bring the joining engine's own idle
 *  native session up to date, which is recorded on that session's segment.
 *  Null when the chat has no conversation to carry (no native session yet):
 *  the switch is a plain restart on the other engine. */
export async function planSwitch(opts: {
  manifest: ConversationManifest | null
  sessionsDir: string
  from: SwitchFrom
  target: { engine: AgentEngineId; model: string | null }
  driver?: SwitchDriver
  /** Resolves once no stopping process writes a native store. */
  storeFree?: (settingsDir: string) => Promise<void>
}): Promise<SwitchPlan | null> {
  const { manifest, from, target } = opts
  if (!manifest && !from.nativeId) return null
  const id = manifest?.id ?? randomUUID()
  const dir = manifest?.dir ?? path.join(opts.sessionsDir, id)
  const base = { ref: { id, dir }, existing: Boolean(manifest), from, sessionsDir: opts.sessionsDir }
  const label = engineLabel(target.engine, target.model)
  const switchMarker = buildSwitchEntry({
    from: { engine: from.engine, model: from.model },
    to: { engine: target.engine, model: target.model, label },
    sessionId: id,
  })
  const capacity = await opts.driver?.nativeCapacity?.(target.model)
  const limit = capacity ? nativePortionLimit(capacity) : null
  const driver =
    limit !== null && opts.driver?.continuation?.budget
      ? {
          ...opts.driver,
          continuation: {
            ...opts.driver.continuation,
            budget: { ...opts.driver.continuation.budget, capacity: limit },
          },
        }
      : opts.driver
  const prior = manifest ? lastNativeSegment(manifest, target.engine) : null
  let reason: ContinuationFallback | undefined
  // An engine that cannot continue a native session starts a new one.
  if (manifest && prior !== null && opts.driver?.resume === 'unsupported') reason = 'no_native_resume'
  else if (manifest && prior !== null) {
    await opts.storeFree?.(manifest.segments[prior]!.settingsDir)
    const resumed = await resumeSegment(manifest, prior, from, target, driver, switchMarker)
    if ('segment' in resumed) return { ...base, label, switchMarker, ...resumed }
    reason = resumed.reason
  }
  const seeded = await seedSegment(base, manifest, target, driver, switchMarker)
  if ('segment' in seeded) return { ...base, label, switchMarker, ...seeded }
  // A seed the driver never tried does not hide why its own session failed.
  if (seeded.reason && !(seeded.reason === 'no_native_seed' && reason)) reason = seeded.reason
  return {
    ...base,
    label,
    switchMarker,
    segment: await freshSegment(base, manifest, target, { switchMarker }),
    continuation: { session: 'fresh', delivery: 'block', ...(reason ? { reason } : {}) },
  }
}

const contextCosts = new WeakMap<
  ConversationSegment,
  {
    file: string
    from: number
    through: number
    estimate: NonNullable<ConversationContinuation['budget']>['estimate']
    legacy: string
    cost: number
  }
>()

export function exceedsContext(
  file: string,
  segment: ConversationSegment,
  source: HandoffSource,
  continuation: ConversationContinuation | undefined,
): boolean {
  const budget = continuation?.budget
  if (budget?.capacity === undefined) return false
  const from = segment.contextFrom ?? 0
  const legacy = JSON.stringify(source.legacyContexts ?? [])
  let counted = contextCosts.get(segment)
  if (
    !counted ||
    counted.file !== file ||
    counted.from !== from ||
    counted.estimate !== budget.estimate ||
    counted.legacy !== legacy ||
    counted.through > fileSize(file)
  ) {
    counted = { file, from, through: from, estimate: budget.estimate, legacy, cost: 0 }
  }
  // The unified archive only appends. Count each complete record once rather
  // than rereading a hundred-megabyte conversation on every background tick.
  const items = readLogEntries(file, counted.through)
  const original = prepareDelivery(null, items, source, undefined).items
  counted.cost += original.reduce(
    (n, { entry }) => n + (isTurnEntry(entry) ? budget.estimate(entry.message?.content) : 0),
    0,
  )
  counted.through = items.at(-1)?.end ?? counted.through
  contextCosts.set(segment, counted)
  return counted.cost + (segment.historyBoundary ? budget.estimate(segment.historyBoundary) : 0) > budget.capacity
}

function rememberBoundary(
  segment: ConversationSegment,
  delivery: { items: readonly { offset: number }[]; earlier?: string },
  end: number,
): void {
  if (!delivery.earlier) return
  segment.contextFrom = delivery.items[0]?.offset ?? end
  segment.historyBoundary = delivery.earlier
}

/** A source can grow while a first-join target starts. Rebuild only that new
 * store when its context no longer fits; an existing native context stays intact. */
export async function refreshSwitchContext(plan: SwitchPlan, driver: SwitchDriver): Promise<SwitchPlan | null> {
  // The archive is not the live native context: the CLI may have compacted
  // it already. A return keeps that context and appends only the missed turns.
  if (plan.continuation.session === 'resume') return null
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeTranscriptPath(plan.from))
  const continuation = driver.continuation
  if (!file || plan.segment.inputCapacity === undefined || !continuation?.budget) return null
  const scoped = {
    ...continuation,
    budget: { ...continuation.budget, capacity: plan.segment.inputCapacity },
  }
  if (!exceedsContext(file, plan.segment, handoffSource(plan.ref.id, manifest, plan.from, plan.segment.engine), scoped))
    return null
  const replacement = await seedSegment(
    plan,
    manifest,
    {
      engine: plan.segment.engine,
      model: plan.segment.model,
    },
    { ...driver, continuation: scoped },
    plan.switchMarker,
  )
  if (!('segment' in replacement))
    throw new Error(`Could not prepare bounded native history: ${replacement.reason ?? 'history unavailable'}`)
  const previous = { ...plan, segment: plan.segment, continuation: plan.continuation }
  plan.segment = replacement.segment
  plan.continuation = replacement.continuation
  // The caller must stop the previous target's writer before discarding it.
  return previous
}

/** Publish exactly the same receipt the target received, without changing
 * any user or assistant message in the archived conversation. */
export function publishHistoryBoundary(plan: SwitchPlan): void {
  if (!plan.segment.historyBoundary) return
  UnifiedLog.of(unifiedLogPath(plan.ref)).append([
    {
      type: 'system',
      subtype: 'history_boundary',
      uuid: `history-boundary:${plan.segment.settingsDir}:${plan.segment.contextFrom}`,
      sessionId: plan.ref.id,
      timestamp: plan.segment.startedAt,
      content: plan.segment.historyBoundary,
    } as never,
  ])
}

/** The engine joins the conversation for the first time: its driver creates a
 *  native session that holds the whole conversation, which the engine resumes.
 *  Null reason: there is nothing to seed (an empty conversation). */
async function seedSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'existing' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason?: ContinuationFallback }> {
  const nativeSource = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const source = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  const all = wholeTurns(
    manifest ? readLogEntries(source) : readLogEntriesWithSwitches(source, 0, Infinity, nativeSource),
  )
  if (!hasTurns(all)) return {}
  if (opensToWrite(driver?.continuation)) {
    // The joining session starts its native session as for any new chat (its
    // own instructions, tools and settings) and the conversation goes into it
    // before the first turn (deliverOpened); the block is ready in case not.
    const segment = await freshSegment(plan, manifest, target, { block: false, switchMarker })
    const to = all.at(-1)!.end
    segment.syncedTo = 0
    segment.inputCapacity = driver?.continuation?.budget?.capacity
    segment.nativeDelivery = { file: source, from: 0, to }
    return { segment, continuation: { session: 'fresh', delivery: 'native' } }
  }
  const delivery = prepareDelivery(
    null,
    all,
    handoffSource(plan.ref.id, manifest, plan.from, target.engine),
    driver?.continuation?.budget,
  )
  const settingsDir = path.join(plan.sessionsDir, randomUUID())
  const seededEnd = all.at(-1)!.end
  const outcome = await seedNative(
    driver?.continuation,
    { engine: target.engine, settingsDir, model: target.model },
    withMarker(delivery.items, switchMarker, seededEnd),
    {
      conversationId: plan.ref.id,
      conversationDir: plan.ref.dir,
      log: source,
      ...(plan.from.cwd ? { cwd: plan.from.cwd } : {}),
      ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
    },
  )
  if (outcome.kind === 'fallback') {
    if (outcome.detail)
      warnLog('Conversation: native seed failed, the history goes as a hidden block', {
        id: plan.ref.id,
        engine: target.engine,
        error: outcome.detail,
      })
    return { reason: outcome.reason }
  }
  const file = nativeTranscriptPath({ settingsDir, nativeId: outcome.nativeId })
  return {
    segment: {
      engine: target.engine,
      nativeId: outcome.nativeId,
      settingsDir,
      model: target.model,
      startedAt: new Date().toISOString(),
      // What the driver wrote is the conversation the log holds already.
      pump: { file, pos: file ? fileSize(file) : 0 },
      pendingContext: null,
      contextBytes: 0,
      legacyContext: null,
      inputCapacity: driver?.continuation?.budget?.capacity,
      ...(delivery.earlier
        ? { contextFrom: delivery.items[0]?.offset ?? all.at(-1)!.end, historyBoundary: delivery.earlier }
        : {}),
      // What the leaving engine writes after this read reaches it later. The
      // first switch read the chat's transcript, which the log starts as a
      // byte copy of: the positions are the log's.
      syncedTo: all.at(-1)!.end,
    },
    continuation: { session: 'fresh', delivery: 'native' },
  }
}

/** The plan's seeded native session will not run (the start or the commit
 *  failed, or the engine began another session): its driver removes it. */
export async function discardSeeded(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
): Promise<void> {
  const { segment } = plan
  if (plan.continuation.session !== 'fresh' || plan.continuation.delivery !== 'native' || !segment.nativeId) return
  try {
    await continuation?.discard?.({
      engine: segment.engine,
      nativeId: segment.nativeId,
      settingsDir: segment.settingsDir,
      model: segment.model,
    })
  } catch (err) {
    warnLog('Conversation: unused native session not removed', { id: plan.ref.id, error: String(err) })
  }
}

/** The joining engine's own native session continues: it gets only what
 *  happened since it holds the conversation. */
async function resumeSegment(
  manifest: ConversationManifest,
  index: number,
  from: SwitchFrom,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason: ContinuationFallback }> {
  const prior = manifest.segments[index]!
  const native = {
    engine: prior.engine,
    nativeId: prior.nativeId!,
    previousNativeIds: prior.previousNativeIds,
    settingsDir: prior.settingsDir,
    model: prior.model,
  }
  // The conversation's queue (the background sync of its sessions), then the
  // session's own: readying its file for resume rewrites its tail, so no write
  // into it may run meanwhile.
  return serialized(manifest.id, () =>
    nativeSerialized(native, async () => {
      if (driver?.prepareSegmentResume && !(await driver.prepareSegmentResume({ ...prior }, {})))
        return { reason: 'native_session_gone' as const }
      return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    }),
  )
}

async function resumeHeld(
  manifest: ConversationManifest,
  index: number,
  native: NativeSession,
  from: SwitchFrom,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation }> {
  const prior = manifest.segments[index]!
  const log = unifiedLogPath(manifest)
  const size = wholeLinesEnd(log)
  const start = prior.syncDelivery?.from ?? syncedEnd(manifest, index, size)
  const limit = prior.syncDelivery?.to ?? size
  const available = readNativeDelta(log, start, limit, manifest, native)
  const all = wholeTurns(available)
  const readTo = all.length === available.length ? limit : (all.at(-1)?.end ?? start)
  // The session holds the conversation up to what this plan read. The leaving
  // engine writes on until its process exits — before the commit, and after
  // the switch marker inside the new segment — and that tail reaches the
  // session from here, never lost behind the segment boundary.
  const source: HandoffSource = {
    ...handoffSource(manifest.id, manifest, from, target.engine),
    ...(switchMarker ? { switchMarker } : {}),
  }
  const delivery =
    (driver?.continuation?.sync || opensToWrite(driver?.continuation)) && all.length
      ? prepareSegmentDelivery(prior, native, all, source, undefined, () => saveManifest(manifest))
      : prepareDelivery(native, all, source, undefined)
  // Everything the native transcript holds is in the log already: the
  // session's own pump copied it before it stopped, and what Bridge writes
  // into it carries log uuids. Its copy goes on from the file's end as it is
  // NOW — readying it for resume may have rewritten earlier lines (a repair),
  // which makes a byte position saved before meaningless.
  const file = prior.pump.file ?? nativeTranscriptPath(prior)
  const segment: ConversationSegment = {
    engine: target.engine,
    nativeId: prior.nativeId,
    previousNativeIds: prior.previousNativeIds,
    settingsDir: prior.settingsDir,
    model: target.model ?? prior.model,
    startedAt: new Date().toISOString(),
    pump: { file, pos: file ? fileSize(file) : 0 },
    pendingContext: null,
    contextBytes: 0,
    legacyContext: prior.legacyContext,
    syncedTo: start,
    syncDelivery: prior.syncDelivery,
    contextFrom: prior.contextFrom,
    historyBoundary: prior.historyBoundary,
    inputCapacity: driver?.continuation?.budget?.capacity,
  }
  const nativeCapable = Boolean(driver?.continuation?.sync || opensToWrite(driver?.continuation))
  if (!hasTurns(delivery.items) && !delivery.earlier && nativeCapable) {
    // Also retire empty cuts left by older versions. No native write is
    // necessary to acknowledge a range containing only service/own rows.
    prior.syncedTo = readTo
    prior.syncDelivery = null
    segment.syncedTo = readTo
    segment.syncDelivery = null
    saveManifest(manifest)
    if (readTo > start && readTo < size) return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    return { segment, continuation: { session: 'resume', delivery: 'none' } }
  }
  const deltaBlock = async () => {
    const handoff = await readHandoff(
      log,
      { ...source, delta: true },
      { from: start, to: readTo, firstLine: lineCountBefore(log, start), skip: heldBy(native) },
    )
    segment.pendingContext = handoff?.text ?? null
    segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
  }
  if (opensToWrite(driver?.continuation)) {
    // Its engine takes the turns once the joining session has the native
    // session open (deliverOpened), which builds the block only if it cannot.
    segment.nativeDelivery = { from: start, to: size }
    return { segment, continuation: { session: 'resume', delivery: 'native' } }
  }
  // Never write an uncommitted switchMarker into an existing native session
  // before commitSwitch: a failed/aborted planSwitch would leave an orphaned
  // record behind. Once committed, deliverSwitchTail appends it from the log.
  const outcome = await syncNative(driver?.continuation, native, delivery.items, {
    conversationId: manifest.id,
    conversationDir: manifest.dir,
    log,
    ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
  })
  if (outcome.kind === 'delivered') {
    // A fact about the native session, kept even if the start then fails.
    prior.syncedTo = readTo
    segment.syncedTo = readTo
    prior.syncDelivery = null
    segment.syncDelivery = null
    prior.syncFallback = null
    saveManifest(manifest)
    if (prior.syncedTo > start && readTo < size)
      return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    // What the driver wrote is in the log already.
    if (file) segment.pump.pos = fileSize(file)
    return { segment, continuation: { session: 'resume', delivery: 'native' } }
  }
  if (outcome.detail)
    warnLog('Conversation: native sync failed, the delta goes as a hidden block', {
      id: manifest.id,
      engine: prior.engine,
      error: outcome.detail,
    })
  prior.syncFallback = outcome.reason
  await deltaBlock()
  return { segment, continuation: { session: 'resume', delivery: 'block', reason: outcome.reason } }
}

/** The joining engine's earlier native session did not come back when it
 *  started (a lost codex thread): it continues in a new session that gets the
 *  whole conversation. */
export async function resumeLostInPlan(
  plan: SwitchPlan,
  reason: ContinuationFallback,
  continuation?: ConversationContinuation,
): Promise<void> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const target = { engine: plan.segment.engine, model: plan.segment.model }
  const all = readLogEntries(unifiedLogPath(plan.ref))
  if (opensToWrite(continuation) && hasTurns(all)) {
    // The session it started takes the whole conversation natively; the
    // block is built only if that fails (deliverOpened).
    const fresh = await freshSegment(plan, manifest, target, { block: false })
    const to = all.at(-1)!.end
    plan.segment = {
      ...fresh,
      settingsDir: plan.segment.settingsDir,
      inputCapacity: plan.segment.inputCapacity,
      syncedTo: to,
      nativeDelivery: { from: 0, to },
    }
    plan.continuation = { session: 'fresh', delivery: 'native' }
    return
  }
  const fresh = await freshSegment(plan, manifest, target, { switchMarker: plan.switchMarker })
  plan.segment = { ...fresh, settingsDir: plan.segment.settingsDir }
  plan.continuation = { session: 'fresh', delivery: 'block', reason }
}

/** The joining engine runs: move the conversation to its segment. */
export function commitSwitch(plan: SwitchPlan): ConversationManifest {
  let manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  if (!manifest) {
    // First switch: the chat becomes a conversation whose first segment is
    // the chat so far; the unified log starts as a copy of its transcript.
    fs.mkdirSync(plan.ref.dir, { recursive: true })
    const source = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
    const log = unifiedLogPath(plan.ref)
    const extraBytes = seedUnifiedLog(log, plan.from.transcript?.file ?? source, source)
    if (extraBytes === 0) copyDigest(source, log)
    const nativeEnd = plan.from.transcript?.nativeEnd ?? wholeLinesEnd(source)
    if (extraBytes > 0 && plan.segment.syncedTo !== undefined) plan.segment.syncedTo += extraBytes
    manifest = {
      version: 1,
      id: plan.ref.id,
      dir: plan.ref.dir,
      createdAt: new Date().toISOString(),
      segments: [
        {
          engine: plan.from.engine,
          nativeId: plan.from.nativeId,
          settingsDir: plan.from.settingsDir,
          model: plan.from.model,
          ...(plan.from.effort ? { effort: plan.from.effort } : {}),
          startedAt: new Date().toISOString(),
          pump: { file: source, pos: nativeEnd },
          logStart: 0,
          ownRanges: [{ from: 0, to: nativeEnd + extraBytes }],
          // Bridge's staged interrupted text is not in this native session yet.
          ...(plan.from.transcript ? { syncedTo: nativeEnd + extraBytes } : {}),
        },
      ],
      active: 0,
    }
    infoLog('Conversation: chat becomes multi-engine', {
      id: plan.ref.id,
      from: plan.from.nativeId,
      engine: plan.from.engine,
    })
  }
  const log = UnifiedLog.of(unifiedLogPath(plan.ref))
  const beforeMarker = log.size()
  const segment = { ...plan.segment, startedAt: new Date().toISOString(), logStart: beforeMarker }
  const marker = plan.switchMarker
  try {
    log.appendSwitchMarker(
      {
        engine: segment.engine,
        model: segment.model,
        label: plan.label,
        fromEngine: plan.from.engine,
        fromModel: plan.from.model,
        ...(marker ? { uuid: marker.uuid, timestamp: marker.timestamp } : {}),
      },
      plan.ref.id,
    )
    if (segment.historyBoundary)
      log.append([
        {
          type: 'system',
          subtype: 'history_boundary',
          uuid: `history-boundary:${segment.settingsDir}:${segment.contextFrom}`,
          sessionId: plan.ref.id,
          timestamp: segment.startedAt,
          content: segment.historyBoundary,
        } as never,
      ])
    // When the target already captured everything up to `beforeMarker` (plus
    // `plan.switchMarker`), advance syncedTo past the committed marker so
    // post-commit tail checks do not trigger a redundant reopen or re-delivery.
    // Resumed native sessions do not receive an uncommitted marker before
    // commitSwitch; deliverSwitchTail appends the committed marker afterwards.
    if (
      marker &&
      segment.syncedTo === beforeMarker &&
      (plan.continuation.session === 'fresh' || plan.continuation.delivery === 'block')
    ) {
      segment.syncedTo = log.size()
    }
    replaceManifest(manifest, {
      ...manifest,
      segments: [
        ...manifest.segments.map((s, i) =>
          i === manifest!.active && plan.from.effort ? { ...s, effort: plan.from.effort } : s,
        ),
        segment,
      ],
      active: manifest.segments.length,
    })
  } catch (error) {
    log.rollback(segment.logStart)
    forgetDigest(log.file)
    throw error
  }
  // The switch marker is now in the unified log; post-commit tail deliveries
  // read it from the log and must not synthesize a duplicate copy.
  plan.switchMarker = undefined
  plan.segment = segment
  return manifest
}

/** The active segment lost its native session (codex no longer has the
 *  thread; the Claude transcript is gone and has no archived copy): it
 *  continues in a new one, which gets the whole conversation again. */
export async function restartSegmentFresh(manifest: ConversationManifest): Promise<ConversationSegment> {
  const segment = activeSegment(manifest)
  warnLog('Conversation: native session of the segment lost, starting a new one', {
    id: manifest.id,
    engine: segment.engine,
    nativeId: segment.nativeId,
  })
  const previous = manifest.segments[manifest.active - 1] ?? segment
  // The new session gets the log up to here; anything later reaches it after.
  segment.syncedTo = wholeLinesEnd(unifiedLogPath(manifest))
  const handoff = await handoffFromLog(unifiedLogPath(manifest), {
    conversationId: manifest.id,
    engine: previous.engine,
    model: previous.model,
    engines: [...new Set(manifest.segments.map((s) => s.engine))],
    target: segment.engine,
  })
  segment.nativeId = null
  segment.previousNativeIds = undefined
  segment.ownRanges = undefined
  segment.syncDelivery = null
  segment.pump = { file: null, pos: 0 }
  segment.startedAt = new Date().toISOString()
  segment.pendingContext = handoff?.text ?? null
  segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
  saveManifest(manifest)
  return segment
}

/** Resume of a segment whose Claude transcript the CLI's cleanup swept: put
 *  back the archived copy (INC-2026-0054). False when there is none. */
export async function ensureSegmentTranscript(segment: ConversationSegment): Promise<boolean> {
  const file = nativeTranscriptPath(segment)
  if (!file) return false
  if (fs.existsSync(file)) return true
  return (await restoreArchivedTranscript(projectsDir(), segment.nativeId!)) !== null
}

/** Archive each resumed transcript once unless its source changes (INC-2026-0054). */
export async function archiveConversation(ref: ConversationRef): Promise<void> {
  await archiveTranscript(unifiedLogPath(ref), ref.id)
  const lastDir = new Map<string, string>()
  for (const { nativeId, settingsDir } of manifestLayout(ref.dir)?.segments ?? []) {
    if (!nativeId || lastDir.get(nativeId) === settingsDir) continue
    lastDir.set(nativeId, settingsDir)
    await archiveTranscript(transcriptPathOf(settingsDir, nativeId), nativeId)
  }
}

/** Explicit deletion: every segment's directory, native transcript and
 *  archive go with the conversation. `owned` guards what may be removed. */
export function deleteConversationFiles(dir: string, owned: (settingsDir: string) => boolean): void {
  const manifest = manifestLayout(dir)
  if (!manifest) return
  for (const segment of manifest.segments) {
    if (segment.nativeId) dropArchivedTranscript(segment.nativeId)
    const file = nativeTranscriptPath(segment)
    if (file) fs.rmSync(file, { force: true })
    if (file) forgetDigest(file)
    if (segment.nativeId)
      fs.rmSync(path.join(slugDirOf(segment.settingsDir), segment.nativeId), { recursive: true, force: true })
    if (segment.settingsDir !== dir && owned(segment.settingsDir))
      fs.rmSync(segment.settingsDir, { recursive: true, force: true })
  }
  fs.rmSync(unifiedLogPath(manifest), { force: true })
  fs.rmSync(skippedLinesPath(unifiedLogPath(manifest)), { force: true })
  UnifiedLog.invalidate(unifiedLogPath(manifest))
  forgetDigest(unifiedLogPath(manifest))
  dropArchivedTranscript(manifest.id)
  forgetManifest(dir)
}

/** The joining session has its engine's native session open — the one it
 *  resumed, or `opened`, the one it started for this conversation: the turns
 *  the switch left to it (continuation syncOpen) go in before its first turn.
 *  On failure the block of the same turns is built then and goes with that
 *  turn instead. */
export async function deliverOpened(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
  opened: string | null,
  final = false,
  nativeOnly = false,
  operation: 'sync' | 'syncOpen' = 'syncOpen',
): Promise<void> {
  const range = plan.segment.nativeDelivery
  if (!range) return
  const budget = continuation?.budget && {
    ...continuation.budget,
    ...(plan.segment.inputCapacity !== undefined ? { capacity: plan.segment.inputCapacity } : {}),
  }
  const session = plan.continuation.session
  const nativeId = session === 'resume' ? plan.segment.nativeId : opened
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const log = range.file ?? unifiedLogPath(plan.ref)
  // Unknown is not empty. Resolve a failed final snapshot with a strict read
  // and persist the resulting cut before acknowledging any delivery.
  const end = range.to ?? wholeLinesEnd(log, true)
  range.to = end
  // Retry the durable cut unchanged, then drain the rest of the plan's
  // snapshot before the joining session accepts its first user turn.
  const limit = Math.min(plan.segment.syncDelivery?.to ?? end, end)
  // A replacement store has none of the lost store's own ranges or receipts.
  const target = {
    engine: plan.segment.engine,
    nativeId: nativeId ?? '',
    previousNativeIds: session === 'resume' ? plan.segment.previousNativeIds : undefined,
    settingsDir: plan.segment.settingsDir,
    model: plan.segment.model,
  }
  const original = manifest
    ? readNativeDelta(log, range.from, limit, manifest, target)
    : readLogEntriesWithSwitches(log, range.from, limit)
  const items = final ? original : wholeTurns(original)
  const through = items.length === original.length ? limit : (items.at(-1)?.end ?? range.from)
  if (through <= range.from && end > range.from) return
  // Only when the native delivery fails: the same turns as the hidden block
  // with the first user turn — the delta to a resumed session (without its
  // own entries), the whole conversation to a new one.
  const block = async (reason: ContinuationFallback) => {
    if (nativeOnly) throw new Error(`Native continuation is pending: ${reason}`)
    const source: HandoffSource = {
      ...handoffSource(plan.ref.id, manifest, plan.from, plan.segment.engine),
      ...(plan.switchMarker ? { switchMarker: plan.switchMarker } : {}),
    }
    const handoff =
      session === 'resume'
        ? await readHandoff(
            log,
            { ...source, delta: true },
            {
              from: range.from,
              to: range.to,
              firstLine: lineCountBefore(log, range.from),
              skip: heldBy({ ...plan.segment, nativeId: plan.segment.nativeId! }),
            },
          )
        : !manifest && readSingleEngineSwitches(log).length > 0
          ? buildHandoff(
              readLogEntriesWithSwitches(log, range.from, range.to).map((i) => i.entry),
              source,
            )
          : await readHandoff(log, source, { from: range.from, to: range.to })
    plan.segment.pendingContext = handoff?.text ?? null
    plan.segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
    plan.continuation = { session, delivery: 'block', reason }
  }
  if (!nativeId) return block('native_sync_failed')
  const outcome = await nativeSerialized(target, async () => {
    const delivery = prepareSegmentDelivery(
      plan.segment,
      target,
      items,
      handoffSource(plan.ref.id, manifest, plan.from, target.engine),
      session === 'resume' || (plan.segment.syncedTo ?? 0) > 0 ? undefined : budget,
      () => {
        if (!manifest) return
        const index =
          session === 'resume'
            ? lastNativeSegment(manifest, target.engine)
            : manifest.segments[manifest.active]?.engine === target.engine
              ? manifest.active
              : null
        if (index !== null) manifest.segments[index]!.syncDelivery = plan.segment.syncDelivery
        saveManifest(manifest)
      },
    )
    rememberBoundary(plan.segment, delivery, through)
    const context = {
      timings: plan.deliveryTimings,
      conversationId: plan.ref.id,
      conversationDir: plan.ref.dir,
      log,
      ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
    }
    const includeMarker = session === 'fresh' && !!plan.switchMarker && through === end
    return !hasTurns(delivery.items) && !delivery.earlier && !includeMarker
      ? { kind: 'delivered' as const }
      : syncNative(
          continuation,
          target,
          withMarker(delivery.items, includeMarker ? plan.switchMarker : undefined, through),
          context,
          operation,
        )
  })
  await serialized(plan.ref.id, async () => {
    const saved = plan.existing ? loadManifest(plan.ref.dir) : null
    const index = saved && session === 'resume' ? lastNativeSegment(saved, target.engine) : null
    const prior = saved && index !== null ? saved.segments[index] : undefined
    const active =
      saved && saved.segments[saved.active]?.settingsDir === plan.segment.settingsDir
        ? saved.segments[saved.active]
        : undefined
    if (outcome.kind === 'delivered') {
      plan.segment.syncedTo = through
      plan.segment.pendingContext = null
      plan.segment.contextBytes = 0
      plan.segment.syncDelivery = null
      plan.segment.nativeDelivery = through < end ? { ...range, from: through } : null
      // The session it started holds the conversation now: the segment's.
      if (session === 'fresh') plan.segment.nativeId = nativeId
      // Advance pump.pos past Bridge-written records in file-backed native
      // journals so SegmentPump never copies imported entries back into the log.
      const nativeFile = plan.segment.pump.file ?? nativeTranscriptPath({ ...plan.segment, nativeId })
      if (nativeFile && fs.existsSync(nativeFile)) {
        plan.segment.pump = { file: nativeFile, pos: fileSize(nativeFile) }
      }
      const patch = {
        syncedTo: through,
        syncFallback: null,
        syncDelivery: null,
        nativeDelivery: plan.segment.nativeDelivery,
        contextFrom: plan.segment.contextFrom,
        historyBoundary: plan.segment.historyBoundary,
        inputCapacity: plan.segment.inputCapacity,
        pump: plan.segment.pump,
      }
      if (prior) Object.assign(prior, patch)
      if (active && active !== prior) Object.assign(active, patch)
    } else {
      if (outcome.detail)
        warnLog('Conversation: native delivery failed, the history goes as a hidden block', {
          id: plan.ref.id,
          engine: target.engine,
          error: outcome.detail,
        })
      if (prior) prior.syncFallback = outcome.reason
    }
    if (saved) saveManifest(saved)
  })
  if (outcome.kind === 'fallback') await block(outcome.reason)
  else if (through > range.from && through < range.to) {
    await deliverOpened(plan, continuation, opened, final, nativeOnly, operation)
  }
}

/** The source kept producing while the target started. Deliver the final cut
 * before committing, using the same source that will seed the unified log. */
export async function deliverSwitchTail(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
  opened: string | null,
  final = false,
  nativeOnly = false,
): Promise<void> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeTranscriptPath(plan.from))
  if (!file) return
  const to = wholeLinesEnd(file, true)
  const from = plan.segment.syncedTo ?? 0
  if (to <= from) {
    plan.segment.nativeDelivery = null
    return
  }
  if (plan.continuation.delivery === 'block') {
    // A pending block has not been consumed. Rebuild it including the tail;
    // replacing it with only the new bytes would discard the initial history.
    const prior = manifest ? lastNativeSegment(manifest, plan.segment.engine) : null
    const start =
      plan.continuation.session === 'resume' && prior !== null && manifest ? syncedEnd(manifest, prior, to) : 0
    const blockSource: HandoffSource = {
      ...handoffSource(plan.ref.id, manifest, plan.from, plan.segment.engine),
      ...(plan.continuation.session === 'resume' ? { delta: true } : {}),
      ...(plan.switchMarker ? { switchMarker: plan.switchMarker } : {}),
    }
    const handoff =
      !manifest && plan.continuation.session !== 'resume' && readSingleEngineSwitches(file).length > 0
        ? buildHandoff(
            readLogEntriesWithSwitches(file, start, to).map((i) => i.entry),
            blockSource,
          )
        : await readHandoff(file, blockSource, {
            from: start,
            to,
            firstLine: lineCountBefore(file, start),
            ...(plan.continuation.session === 'resume' && plan.segment.nativeId
              ? { skip: heldBy({ ...plan.segment, nativeId: plan.segment.nativeId }) }
              : {}),
          })
    plan.segment.pendingContext = handoff?.text ?? null
    plan.segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
    return
  }
  plan.segment.nativeDelivery = { file, from, to }
  await deliverOpened(plan, continuation, opened ?? plan.segment.nativeId, final, nativeOnly)
}

/** A service marker or the target's own entries need no native writer. */
export function switchTailHasTurns(plan: SwitchPlan, final = false): boolean {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const nativeSource = nativeTranscriptPath(plan.from)
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  if (!file) return false
  const from = plan.segment.syncedTo ?? 0
  const to = wholeLinesEnd(file, true)
  const items = manifest
    ? readNativeDelta(file, from, to, manifest, plan.segment)
    : readLogEntriesWithSwitches(file, from, to, nativeSource ?? file)
  return hasTurns(final ? items : wholeTurns(items))
}

/** A final append may outlive the CLI that was opened for a switch. Retry its
 * durable cut while the native store is closed, before resuming that CLI. */
export async function retryNativeDelivery(
  manifest: ConversationManifest,
  continuation: ConversationContinuation | undefined,
): Promise<void> {
  const segment = activeSegment(manifest)
  if (!segment.nativeDelivery || !segment.nativeId) return
  const plan: SwitchPlan = {
    ref: { id: manifest.id, dir: manifest.dir },
    existing: true,
    from: segment,
    segment,
    label: engineLabel(segment.engine, segment.model),
    continuation: { session: 'resume', delivery: 'native' },
    sessionsDir: path.dirname(segment.settingsDir),
  }
  await deliverOpened(plan, continuation, segment.nativeId, true, true, 'sync')
}

export function pendingNativeDelivery(ref: ConversationRef): boolean {
  const manifest = loadManifest(ref.dir)
  return !!(manifest && activeSegment(manifest).nativeDelivery)
}
/** Hidden context for the active segment's next user turn (the history a new
 *  native session starts with). Taken once; null when there is none. */
export function takeTurnContext(ref: ConversationRef): string | null {
  const text = peekTurnContext(ref)
  if (text) acknowledgeTurnContext(ref, text)
  return text
}

/** Read without consuming: a queued or refused message has not used history.
 *  When `submissionId` is supplied, bind the pending context to that ID on disk
 *  so a retry after disconnect/restart resends the exact same package. */
export function peekTurnContext(ref: ConversationRef, submissionId?: string): string | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = activeSegment(manifest)
  const text = segment.pendingContext ?? null
  if (!text) return null
  if (submissionId) {
    const key = path.resolve(ref.dir)
    const bound = segment.pendingContextSubmissionId
    // One message carries the history at a time: another one prepared before
    // it is accepted or released goes without. A binding from before a
    // restart has no live message here, so a new one takes it over.
    if (bound && bound !== submissionId && carriers.get(key) === bound) return null
    carriers.set(key, submissionId)
    if (bound !== submissionId) {
      segment.pendingContextSubmissionId = submissionId
      saveManifest(manifest)
    }
  }
  return text
}
/** The message carrying each conversation's pending history in this process. */
const carriers = new Map<string, string>()

/** Unbind a cancelled/dropped submission without discarding the pending context. */
export function releaseTurnContext(ref: ConversationRef, submissionId: string): void {
  const key = path.resolve(ref.dir)
  if (carriers.get(key) === submissionId) carriers.delete(key)
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  const segment = activeSegment(manifest)
  if (segment.pendingContextSubmissionId !== submissionId) return
  segment.pendingContextSubmissionId = null
  saveManifest(manifest)
}

/** Commit only the context actually delivered, never a newer handoff.
 *  Whichever submission actually delivers this exact pending context clears it
 *  (even if an earlier submission ended as `uncertain` or was lost on restart). */
export function acknowledgeTurnContext(ref: ConversationRef, text: string, _submissionId?: string): void {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  const segment = activeSegment(manifest)
  if (segment.pendingContext !== text) return
  carriers.delete(path.resolve(ref.dir))
  segment.pendingContext = null
  segment.pendingContextSubmissionId = null
  if (segment.syncDelivery) segment.syncedTo = segment.syncDelivery.to
  segment.syncDelivery = null
  saveManifest(manifest)
}

/** Where the running segment's sub-agent transcripts are. */
export function segmentSubagentsDir(ref: ConversationRef): string | null {
  const manifest = loadManifest(ref.dir)
  const segment = manifest ? activeSegment(manifest) : null
  return segment?.nativeId ? path.join(slugDirOf(segment.settingsDir), segment.nativeId, 'subagents') : null
}

/** Copy the running segment's native transcript into the unified log.
 *  `onCopied`: entries reached the log (the other engines' sessions can be
 *  brought up to date). */
export function startSegmentPump(ref: ConversationRef, onCopied?: () => void, index?: number): SegmentPump | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = index === undefined ? activeSegment(manifest) : manifest.segments[index]!
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  const save = () => {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      try {
        saveManifest(manifest)
      } catch (err) {
        warnLog('Conversation: manifest save failed', { id: manifest.id, error: String(err) })
      }
    }, 200)
    saveTimer.unref?.()
  }
  const pump = new SegmentPump({
    dir: slugDirOf(segment.settingsDir),
    log: UnifiedLog.of(unifiedLogPath(ref)),
    from: segment.pump,
    // A brand-new segment's transcript is written after it started; the
    // directory is its own, so a small clock margin is enough.
    since: segment.pump.file ? 0 : Date.parse(segment.startedAt) - 5_000,
    onProgress: (at) => {
      segment.pump = at
      save()
      onCopied?.()
    },
    onCopiedRange: (range) => {
      const ranges = (segment.ownRanges ??= [])
      const last = ranges.at(-1)
      if (last?.to === range.from) last.to = range.to
      else ranges.push(range)
    },
    onNativeId: (id) => {
      if (segment.nativeId === id) return
      if (segment.nativeId)
        segment.previousNativeIds = [...new Set([...(segment.previousNativeIds ?? []), segment.nativeId])]
      segment.nativeId = id
      saveManifest(manifest)
    },
    onStop: () => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = null
      saveManifest(manifest)
    },
  })
  pump.start()
  return pump
}

/** The running segment changed its model in place (resume and later switches
 *  use it). */
export function noteSegmentModel(ref: ConversationRef, model: string): void {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  activeSegment(manifest).model = model
  saveManifest(manifest)
}

/** The effort an engine last ran on in this conversation (its latest segment
 *  that recorded one); null when it has not run here. */
export function engineEffortIn(manifest: ConversationManifest | null, engine: AgentEngineId): string | null {
  const segments = manifest?.segments ?? []
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!
    if (segment.engine === engine && segment.effort) return segment.effort
  }
  return null
}
