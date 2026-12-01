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
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '../../shared/agent-events'
import { engineDisplayName } from '../engine/engines'
import { readHandoff, type HandoffSource } from '../engine/handoff'
import { copyDigest, forgetDigest, handoffFromLog } from '../engine/transcript-digest'
import type { SessionConfig } from '../types/pty'
import {
  hasTurns,
  lastNativeSegment,
  seedNative,
  serialized,
  syncNative,
  syncedEnd,
  type ContinuationFallback,
  type ConversationContinuation,
} from './continuation'
import { computeProjectSlug } from '../pty/jsonl-watcher'
import { archiveTranscript, dropArchivedTranscript, restoreArchivedTranscript } from '../pty/transcript-archive'
import { infoLog, warnLog } from '../logging'
import {
  activeSegment,
  forgetManifest,
  loadManifest,
  manifestLayout,
  saveManifest,
  type ConversationManifest,
  type ConversationSegment,
} from './manifest'
import { SegmentPump } from './segment-pump'
import { UnifiedLog, lineCountBefore, readLogEntries, seedUnifiedLog } from './unified-log'

export interface ConversationRef {
  id: string
  dir: string
}

function projectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects')
}

/** Slug directory of a settings directory (where its transcripts are). */
export function slugDirOf(settingsDir: string): string {
  return path.join(projectsDir(), computeProjectSlug(settingsDir))
}

/** The conversation's unified log (its client-facing transcript). */
export function unifiedLogPath(ref: ConversationRef): string {
  return path.join(slugDirOf(ref.dir), `${ref.id}.jsonl`)
}

/** Native transcript of a segment (Claude JSONL or Bridge's codex projection). */
export function nativeTranscriptPath(segment: Pick<ConversationSegment, 'nativeId' | 'settingsDir'>): string | null {
  return segment.nativeId ? path.join(slugDirOf(segment.settingsDir), `${segment.nativeId}.jsonl`) : null
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

export function engineLabel(engine: AgentEngineId, model: string | null): string {
  return model ? model : engineDisplayName(engine)
}

/** The chat the switch leaves: its engine and native session. */
export interface SwitchFrom {
  engine: AgentEngineId
  nativeId: string | null
  settingsDir: string
  model: string | null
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
  ref: ConversationRef
  /** The conversation exists already (a later switch). */
  existing: boolean
  from: SwitchFrom
  segment: ConversationSegment
  label: string
  continuation: SwitchContinuation
  sessionsDir: string
}

/** What the switch asks of the joining engine's driver. */
export interface SwitchDriver {
  continuation?: ConversationContinuation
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
    target,
  }
}

/** A new native session that gets the whole conversation as a hidden block. */
async function freshSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'existing' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
): Promise<ConversationSegment> {
  const handoff = await handoffFromLog(
    manifest ? unifiedLogPath(plan.ref) : path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`),
    handoffSource(plan.ref.id, manifest, plan.from, target.engine),
  )
  return {
    engine: target.engine,
    nativeId: null,
    settingsDir: path.join(plan.sessionsDir, randomUUID()),
    model: target.model,
    startedAt: new Date().toISOString(),
    pump: { file: null, pos: 0 },
    pendingContext: handoff?.text ?? null,
    contextBytes: handoff ? Buffer.byteLength(handoff.text) : 0,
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
  const prior = manifest ? lastNativeSegment(manifest, target.engine) : null
  let reason: ContinuationFallback | undefined
  if (manifest && prior !== null) {
    await opts.storeFree?.(manifest.segments[prior]!.settingsDir)
    const resumed = await resumeSegment(manifest, prior, from, target, opts.driver)
    if ('segment' in resumed) return { ...base, label, ...resumed }
    reason = resumed.reason
  }
  const seeded = await seedSegment(base, manifest, target, opts.driver)
  if ('segment' in seeded) return { ...base, label, ...seeded }
  // A seed the driver never tried does not hide why its own session failed.
  if (seeded.reason && !(seeded.reason === 'no_native_seed' && reason)) reason = seeded.reason
  return {
    ...base,
    label,
    segment: await freshSegment(base, manifest, target),
    continuation: { session: 'fresh', delivery: 'block', ...(reason ? { reason } : {}) },
  }
}

/** The engine joins the conversation for the first time: its driver creates a
 *  native session that holds the whole conversation, which the engine resumes.
 *  Null reason: there is nothing to seed (an empty conversation). */
async function seedSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason?: ContinuationFallback }> {
  const source = manifest
    ? unifiedLogPath(plan.ref)
    : path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const items = readLogEntries(source)
  if (!hasTurns(items)) return {}
  const settingsDir = path.join(plan.sessionsDir, randomUUID())
  const outcome = await seedNative(
    driver?.continuation,
    { engine: target.engine, settingsDir, model: target.model },
    items,
    { conversationId: plan.ref.id, log: source },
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
    },
    continuation: { session: 'fresh', delivery: 'native' },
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
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason: ContinuationFallback }> {
  const prior = manifest.segments[index]!
  if (driver?.prepareSegmentResume && !(await driver.prepareSegmentResume({ ...prior }, {})))
    return { reason: 'native_session_gone' }
  const log = unifiedLogPath(manifest)
  return serialized(manifest.id, async () => {
    const size = UnifiedLog.of(log).size()
    const start = syncedEnd(manifest, index, size)
    const items = readLogEntries(log, start)
    // Everything the native transcript holds is in the log already: the
    // session's own pump copied it before it stopped, and what Bridge writes
    // into it carries log uuids. Its copy goes on from the file's end as it is
    // NOW — readying it for resume may have rewritten earlier lines (a repair),
    // which makes a byte position saved before meaningless.
    const file = prior.pump.file ?? nativeTranscriptPath(prior)
    const segment: ConversationSegment = {
      engine: target.engine,
      nativeId: prior.nativeId,
      settingsDir: prior.settingsDir,
      model: target.model ?? prior.model,
      startedAt: new Date().toISOString(),
      pump: { file, pos: file ? fileSize(file) : 0 },
      pendingContext: null,
      contextBytes: 0,
    }
    if (!hasTurns(items)) return { segment, continuation: { session: 'resume', delivery: 'none' } }
    const deltaBlock = async () => {
      const handoff = await readHandoff(
        log,
        { ...handoffSource(manifest.id, manifest, from, target.engine), delta: true },
        { from: start, firstLine: lineCountBefore(log, start) },
      )
      segment.pendingContext = handoff?.text ?? null
      segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
    }
    if (!driver?.continuation?.sync && driver?.continuation?.syncOpen) {
      // Its engine takes the turns when it opens the session; the block is
      // ready in case it cannot.
      await deltaBlock()
      segment.nativeDelivery = { from: start, to: items[items.length - 1]!.end }
      return { segment, continuation: { session: 'resume', delivery: 'native' } }
    }
    const native = {
      engine: prior.engine,
      nativeId: prior.nativeId!,
      settingsDir: prior.settingsDir,
      model: prior.model,
    }
    const outcome = await syncNative(driver?.continuation, native, items, { conversationId: manifest.id, log })
    if (outcome.kind === 'delivered') {
      // A fact about the native session, kept even if the start then fails.
      prior.syncedTo = items[items.length - 1]!.end
      prior.syncFallback = null
      saveManifest(manifest)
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
  })
}

/** The joining engine's earlier native session did not come back when it
 *  started (a lost codex thread): it continues in a new session that gets the
 *  whole conversation. */
export async function resumeLostInPlan(plan: SwitchPlan, reason: ContinuationFallback): Promise<void> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const fresh = await freshSegment(plan, manifest, { engine: plan.segment.engine, model: plan.segment.model })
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
    seedUnifiedLog(log, source)
    copyDigest(source, log)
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
          startedAt: new Date().toISOString(),
          pump: { file: source, pos: fs.statSync(log).size },
          logStart: 0,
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
  const segment = { ...plan.segment, startedAt: new Date().toISOString(), logStart: log.size() }
  log.appendSwitchMarker({ engine: segment.engine, model: segment.model, label: plan.label }, plan.ref.id)
  manifest.segments.push(segment)
  manifest.active = manifest.segments.length - 1
  saveManifest(manifest)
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
  const handoff = await handoffFromLog(unifiedLogPath(manifest), {
    conversationId: manifest.id,
    engine: previous.engine,
    model: previous.model,
    engines: [...new Set(manifest.segments.map((s) => s.engine))],
    target: segment.engine,
  })
  segment.nativeId = null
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

/** Durable copies of a conversation that ends: its unified log and every
 *  segment's native transcript (INC-2026-0054 for multi-engine chats). */
export async function archiveConversation(ref: ConversationRef): Promise<void> {
  await archiveTranscript(unifiedLogPath(ref), ref.id)
  const manifest = manifestLayout(ref.dir)
  for (const segment of manifest?.segments ?? []) {
    const file = nativeTranscriptPath(segment)
    if (file) await archiveTranscript(file, segment.nativeId!)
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
  forgetDigest(unifiedLogPath(manifest))
  dropArchivedTranscript(manifest.id)
  forgetManifest(dir)
}

/** The joining session has its engine's native session open: the turns the
 *  switch left to it (continuation syncOpen) go in before its first turn. On
 *  failure the plan's block goes with that turn instead. */
export async function deliverOpened(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
): Promise<void> {
  const range = plan.segment.nativeDelivery
  if (!range) return
  plan.segment.nativeDelivery = null
  const nativeId = plan.segment.nativeId
  // A session that started a new native session instead has the whole history.
  if (plan.continuation.session !== 'resume' || !nativeId) return
  const log = unifiedLogPath(plan.ref)
  const items = readLogEntries(log, range.from).filter((i) => i.end <= range.to)
  const target = {
    engine: plan.segment.engine,
    nativeId,
    settingsDir: plan.segment.settingsDir,
    model: plan.segment.model,
  }
  const outcome = await syncNative(continuation, target, items, { conversationId: plan.ref.id, log }, 'syncOpen')
  await serialized(plan.ref.id, async () => {
    const manifest = loadManifest(plan.ref.dir)
    const index = manifest ? lastNativeSegment(manifest, target.engine) : null
    const prior = manifest && index !== null ? manifest.segments[index] : undefined
    if (outcome.kind === 'delivered') {
      plan.segment.pendingContext = null
      plan.segment.contextBytes = 0
      if (prior) Object.assign(prior, { syncedTo: range.to, syncFallback: null })
    } else {
      if (outcome.detail)
        warnLog('Conversation: native delivery failed, the delta goes as a hidden block', {
          id: plan.ref.id,
          engine: target.engine,
          error: outcome.detail,
        })
      if (prior) prior.syncFallback = outcome.reason
      plan.continuation = { session: 'resume', delivery: 'block', reason: outcome.reason }
    }
    if (manifest) saveManifest(manifest)
  })
}
/** Hidden context for the active segment's next user turn (the history a new
 *  native session starts with). Taken once; null when there is none. */
export function takeTurnContext(ref: ConversationRef): string | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = activeSegment(manifest)
  if (!segment.pendingContext) return null
  const text = segment.pendingContext
  segment.pendingContext = null
  saveManifest(manifest)
  return text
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
export function startSegmentPump(ref: ConversationRef, onCopied?: () => void): SegmentPump | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = activeSegment(manifest)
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
    onNativeId: (id) => {
      if (segment.nativeId === id) return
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
