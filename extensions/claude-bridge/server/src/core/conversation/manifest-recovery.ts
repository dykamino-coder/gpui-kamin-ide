// A chat of several engines whose conversation.json is gone (its settings
// directory was cleared, the file deleted). The shared log is whole and records
// every switch, so the list of engines is read back from it. Without the list
// the chat would open as a chat of the engine that wrote the log's first line,
// on the shared log itself, and no engine would get the conversation.
import { randomUUID } from 'node:crypto'
import { present } from '../utils/file-state'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { engineOrLegacy } from '../engine/engines'
import { infoLog } from '../logging'
import { readJsonlLines } from '../pty/jsonl-lines'
import { serialized } from './write-queue'
import { type ConversationRef, unifiedLogPath } from './conversation-ref'
import { restartSegmentFresh } from './segment-restore'
import {
  type ConversationManifest,
  type ConversationSegment,
  hasManifest,
  isConversationDir,
  loadManifest,
} from './manifest'
import { ENGINE_SWITCH_SUBTYPE, isSwitchEntry } from './switch-record'

/** The conversation's manifest, rebuilt from its log and saved; null when the
 *  log records no switch. No native session is known any more, so the engine
 *  the chat was on continues in a new one that gets the whole conversation. */
export async function recoverManifest(
  ref: ConversationRef,
  signal?: AbortSignal,
): Promise<ConversationManifest | null> {
  const log = unifiedLogPath(ref)
  if (!isConversationDir(ref.dir, ref.id) || !present(log)) return null
  return serialized(ref.id, async () => {
    // Another opening of the same chat came first.
    if (hasManifest(ref.dir)) return loadManifest(ref.dir)
    const segments = await loggedSegments(log, ref.dir, signal)
    const active = segments.length - 1
    if (active < 0) return null
    segments[active]!.settingsDir = path.join(path.dirname(ref.dir), randomUUID())
    const manifest: ConversationManifest = {
      version: 1,
      id: ref.id,
      dir: ref.dir,
      createdAt: segments[0]!.startedAt,
      segments,
      active,
    }
    // Saved only with the history its new native session is to get.
    await restartSegmentFresh(manifest)
    infoLog('Conversation: list of engines rebuilt from the log', {
      id: ref.id,
      engines: segments.map((s) => s.engine),
    })
    return manifest
  })
}

async function loggedSegments(log: string, dir: string, signal?: AbortSignal): Promise<ConversationSegment[]> {
  const segments: ConversationSegment[] = []
  const add = (engine: unknown, model: string | null | undefined, startedAt: string, logStart: number) =>
    segments.push({
      engine: engineOrLegacy(engine),
      nativeId: null,
      settingsDir: dir,
      model: model ?? null,
      startedAt,
      pump: { file: null, pos: 0 },
      logStart,
    })
  let first: JsonlEntry | undefined
  for await (const line of readJsonlLines(log, { signal })) {
    if (first && !line.text.includes(ENGINE_SWITCH_SUBTYPE)) continue
    const entry = parsed(line.text)
    if (!entry) continue
    first ??= entry
    if (!isSwitchEntry(entry)) continue
    const startedAt = entry.timestamp ?? new Date().toISOString()
    if (!segments.length)
      add(entry.fromEngine ?? (first as { engine?: unknown }).engine, entry.fromModel, first.timestamp ?? startedAt, 0)
    const current = segments.at(-1)!
    // A model chosen inside one engine is recorded the same way.
    if (engineOrLegacy(entry.engine) === current.engine) current.model = entry.model ?? current.model
    else add(entry.engine, entry.model, startedAt, line.start)
  }
  return segments
}

function parsed(line: string): JsonlEntry | null {
  try {
    return JSON.parse(line) as JsonlEntry
  } catch {
    return null
  }
}
