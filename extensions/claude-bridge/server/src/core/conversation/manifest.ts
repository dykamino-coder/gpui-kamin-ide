// ============================================================================
// One conversation across engines (owner decision 2026-11-12).
//
// A chat tab is ONE logical conversation. Switching the model to the other
// engine (Claude CLI <-> codex app-server) does not open a new chat: the
// conversation becomes a chain of segments, each run by one engine in its own
// native session (Claude CLI conversation / codex thread), e.g.
//   [claude A][codex B][claude C]
// The client sees one transcript: Bridge keeps a single normalized log of the
// whole conversation (unified-log.ts), into which every segment's native
// transcript is copied as it grows (segment-pump.ts). The client's
// conversation id is the logical id; native ids stay on the server, here.
//
// How others do it: chat clients that switch providers mid-conversation
// (Cursor, Zed, Continue, Open WebUI) keep a provider-neutral message list and
// resend it to whichever model answers next. Bridge's engines are agent CLIs
// with their own session stores, so the neutral list is Bridge's own normalized
// transcript (JsonlEntry, one shape for both engines); a new segment starts
// with that history as a hidden block in its first user turn (handoff.ts).
// An engine that already ran in the conversation continues ITS native session
// on return, and only what happened since it left is delivered to it — by the
// engine's driver natively, else as a hidden block (continuation.ts).
//
// The manifest lives next to the conversation's own settings directory
// (`conversation.json`), on the same persistent volume as the sessions.
// ============================================================================

import { present, readIfPresent } from '../utils/file-state'
import type { PumpPosition } from './pump-options'
import fs from 'node:fs'
import path from 'node:path'
import { replaceFile } from '../utils/replace-file'
import { SharedWhileHeld } from './shared-while-held'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineOrLegacy } from '../engine/engines'

export const MANIFEST_FILE = 'conversation.json'

export interface ConversationSegment {
  engine: AgentEngineId
  /** Native session id (Claude conversation / codex thread); null until known. */
  nativeId: string | null
  /** Earlier ids in this same native session lineage. */
  previousNativeIds?: string[]
  /** `/clear` started another chat in `settingsDir`: a newer transcript there
   *  is this segment's only if its engine runs it (leave-conversation.ts). */
  otherChats?: true
  /** Exact unified-log ranges copied from this native session. Unlike segment
   *  boundaries these do not include late writes from a leaving engine. */
  ownRanges?: Array<{ from: number; to: number }>
  /** The segment engine's own settings directory (its transcript slug). */
  settingsDir: string
  model: string | null
  /** The effort the segment's engine last ran on, recorded when the chat left
   *  it: a switch back to that engine starts on it again. */
  effort?: string | null
  startedAt: string
  /** Copy position in the native transcript (segment-pump.ts). */
  pump: PumpPosition
  /** The same continuation point in the two journals at switch time. Unlike
   * pump.pos it stays fixed when the segment grows or restarts. */
  join?: { native: string | null; shared: string }
  /** Byte offset in the unified log where the segment begins (its switch
   *  marker; 0 for the chat's first segment). */
  logStart?: number
  /** The conversation so far, as a hidden block for the segment's first user
   *  turn (handoff.ts); null once sent. Kept here so a server restart before
   *  that turn does not lose it. */
  pendingContext?: string | null
  /** Submission ID currently carrying `pendingContext`, kept until the driver
   *  confirms receipt so retries resend the exact same (text, context) pair. */
  pendingContextSubmissionId?: string | null
  /** Size of the history the segment started with (UTF-8 bytes). */
  contextBytes?: number
  /** Cached migration receipt for the first native user turn, never a
   * heuristic that hides arbitrary user markup. null: inspected, no insert. */
  legacyContext?: { uuid: string; bytes: number; sha256: string } | null
  /** Byte offset in the unified log up to which the segment's native session
   *  holds the conversation: its own turns and what Bridge delivered to it
   *  since (continuation.ts). Absent: where the next segment begins. */
  syncedTo?: number
  /** First unified-log byte loaded into this native context. Older history
   * remains readable through the project-session tools. */
  contextFrom?: number
  /** Identical receipt shown to the target and the user. */
  historyBoundary?: string
  /** Frozen admission allowance for this model, not the old media budget. */
  inputCapacity?: number
  /** Frozen before a native write: a retry must use the same summary and cut,
   *  even if more turns have reached the log since a partial write. */
  syncDelivery?: {
    from: number
    to: number
    nativeFrom: number
    mediaFrom?: number
    mediaBudget?: number
    earlier?: string
  } | null
  /** Why the native session could not be brought up to date natively the last
   *  time it was tried (diagnostics; cleared once it is). */
  syncFallback?: string | null
  /** Log range [from, to) the segment's native session — resumed, or started
   *  new by the joining session — is to take once that session has it open
   *  (continuation syncOpen); the block of the same turns is built only if
   *  that fails. `file`: the chat's transcript the log is about
   *  to be copied from (a first switch), else the log. Cleared once tried,
   *  before the switch commits. */
  nativeDelivery?: { file?: string; from: number; to?: number } | null
}

export interface ConversationManifest {
  version: 1
  /** Logical conversation id — the id the client holds. */
  id: string
  /** Settings directory of the conversation itself (holds the unified log). */
  dir: string
  createdAt: string
  segments: ConversationSegment[]
  /** Index of the segment whose engine runs the conversation now. */
  active: number
}

export function manifestPath(dir: string): string {
  return path.join(dir, MANIFEST_FILE)
}

/** A start would treat the chat as Claude's own and rewrite its shared log. */
export class UnreadableManifestError extends Error {
  constructor() {
    super(
      "The chat's list of engines (conversation.json) could not be read. The chat was not opened, to keep its history whole.",
    )
  }
}

/** A manifest is there, whether or not it can be read. */
export function hasManifest(dir: string): boolean {
  return present(manifestPath(dir))
}

/** Whether `dir` (a settings directory or its project folder) is that of a chat
 *  of several engines: Bridge names it after the chat (planSwitch), while any
 *  other chat's directory is named before its engine chooses the chat's id. */
export function isConversationDir(dir: string, id: string): boolean {
  return dir.endsWith(id) || hasManifest(dir)
}
/** The manifest's structure, segments' engines not yet read. */
function readManifestFile(dir: string): ConversationManifest | null {
  const raw = readIfPresent(() => fs.readFileSync(manifestPath(dir), 'utf8'))
  if (raw === undefined) return null
  try {
    const m = JSON.parse(raw) as ConversationManifest
    if (m?.version !== 1 || typeof m.id !== 'string' || !Array.isArray(m.segments) || m.segments.length === 0)
      return null
    if (!(m.active >= 0 && m.active < m.segments.length)) return null
    return m
  } catch {
    return null
  }
}

/** The conversation's manifest; null when there is none (or it is torn).
 *  Every segment's engine is read here, where the data comes in: a segment of
 *  an engine this server does not run throws UnknownEngineError, so no later
 *  switch or restart meets an engine id that is not one. A segment written
 *  without an engine is a legacy Claude one. */
export function readManifest(dir: string): ConversationManifest | null {
  const m = readManifestFile(dir)
  for (const segment of m?.segments ?? []) segment.engine = engineOrLegacy(segment.engine)
  return m
}

/** Where a conversation's segments keep their files, whatever engines they
 *  name: archiving or deleting files needs no engine, so a conversation of an
 *  engine this server does not run can still be deleted. */
export function manifestLayout(dir: string): {
  id: string
  dir: string
  segments: ReadonlyArray<Pick<ConversationSegment, 'nativeId' | 'previousNativeIds' | 'settingsDir'>>
} | null {
  return loaded.get(path.resolve(dir)) ?? readManifestFile(dir)
}

/** Atomic replace: a torn manifest would orphan the whole conversation. */
export function writeManifest(manifest: ConversationManifest): void {
  fs.mkdirSync(manifest.dir, { recursive: true })
  replaceFile(manifestPath(manifest.dir), JSON.stringify(manifest, null, 1))
}

export function activeSegment(manifest: ConversationManifest): ConversationSegment {
  return manifest.segments[manifest.active]!
}

// One in-memory manifest per conversation: the switch and the segment pump
// update the same object, so neither can write back a stale copy. It is shared
// only while something holds it; an idle conversation is read from disk again.
const loaded = new SharedWhileHeld<ConversationManifest>()

export function loadManifest(dir: string): ConversationManifest | null {
  const cached = loaded.get(path.resolve(dir))
  if (cached) return cached
  const manifest = readManifest(dir)
  if (manifest) loaded.set(path.resolve(dir), manifest)
  return manifest
}

export function saveManifest(manifest: ConversationManifest): void {
  writeManifest(manifest)
  loaded.set(path.resolve(manifest.dir), manifest)
}

/** Publish a switch only after its replacement is durable. Existing pumps
 * retain the shared object's identity. */
export function replaceManifest(current: ConversationManifest, replacement: ConversationManifest): void {
  writeManifest(replacement)
  Object.assign(current, replacement)
  loaded.set(path.resolve(current.dir), current)
}

/** The conversation was deleted: drop its in-memory manifest. */
export function forgetManifest(dir: string): void {
  loaded.delete(path.resolve(dir))
}

/** Tests: forget cached manifests. */
export function resetManifestCacheForTests(): void {
  loaded.clear()
}

/** Manifests something still holds. */
export function liveManifests(): number {
  return loaded.live()
}
