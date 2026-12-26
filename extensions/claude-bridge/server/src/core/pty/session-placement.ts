// Where a session's conversation is: its settings directory, its manifest and
// engine. A start uses it, and an opening that shows a chat without starting it
// (session-ws-asleep-opening.ts) finds the same conversation the start will.
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { activeSegment, hasManifest, loadManifest, UnreadableManifestError } from '../conversation/manifest'
import { recoverManifest } from '../conversation/manifest-recovery'
import { transcriptPathOf } from '../conversation/native-paths'
import { engineOrLegacy, UnknownEngineError } from '../engine/engines'
import { debugLog, infoLog, warnLog } from '../logging'
import type { SessionConfig } from '../types/pty'
import { followCompactLinks, recordCompactLink } from './compact-links'
import type { SessionPlacement } from './session-opening'
import { findOrRecreateSettingsDir, resolveNewestInChain } from './session-resume-helpers'
import { ResumeNotFoundError } from './session-resume-not-found'
import { SESSIONS_BASE, sanitizeDirName } from './session-settings'
import { startupStep } from './session-startup'
import { transcriptEngine } from './transcript-engine'

export type PlacedConversation = Awaited<ReturnType<typeof placeConversation>>

/** Finds the conversation and writes what it settles into `config` (the resumed id, the engine). */
export async function placeConversation(
  tokenId: string,
  sessionId: string,
  config: SessionConfig,
  signal?: AbortSignal,
) {
  // INC-2026-0070: the identity the client asked for, before chain-following
  // or a not-found fallback rewrites config.resumeConversationId.
  const requestedResumeId = config.resumeConversationId

  // The client may bring an OLD conversationId: a compact changed the file while
  // it was offline, and the notice went to a closed socket. Resuming the old id
  // brought the file from before the compact back, and the chat went back with it.
  // So the saved chain of compacts is followed to the newest id.
  if (config.resumeConversationId) {
    const tip = followCompactLinks(config.resumeConversationId)
    if (tip !== config.resumeConversationId) {
      infoLog('Resume: following compact chain', { requested: config.resumeConversationId, tip })
      config.resumeConversationId = tip
    }
  }

  // Reuse existing settingsDir when restarting (model/effort change with --resume).
  // This preserves the same project slug so Claude CLI can find the JSONL file.
  let settingsDir: string
  let resumeNotFound = false
  let settingsDirSource: 'found' | 'fresh' | 'fresh_not_found' | 'reuse' = 'fresh'
  if (config.reuseSettingsDir) {
    settingsDir = config.reuseSettingsDir
    settingsDirSource = 'reuse'
  } else if (config.resumeConversationId) {
    // Resume from UI: find or recreate the settingsDir whose slug matches
    // the one in ~/.claude/projects/ containing <conversationId>.jsonl.
    const found = await startupStep(signal, 'Finding conversation settings', () =>
      findOrRecreateSettingsDir(config.resumeConversationId!, tokenId),
    )
    if (found) {
      settingsDir = found
      settingsDirSource = 'found'
      debugLog('Resume: using settingsDir for conversationId', {
        settingsDir,
        conversationId: config.resumeConversationId,
      })
    } else {
      if (config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      // Legacy clients require a fresh session response.
      // The conversation JSONL exists in NO slug dir — it's gone (expired /
      // deleted / never on this server / different machine). Passing
      // `--resume <id>` here makes the CLI exit code 1 ("No conversation found"),
      // the client reconnects and re-resumes the SAME ghost id, and it blinks
      // forever (Reconnecting…). Start a FRESH session instead: drop the resume
      // so no `--resume` is passed. The new session mints a new conversationId,
      // the JSONL watcher reports it via `session:conversation-id`, and the
      // client adopts it — the loop can't recur.
      const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
      settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
      warnLog('Resume: conversation not found anywhere — starting a FRESH session', {
        conversationId: config.resumeConversationId,
      })
      config.resumeConversationId = undefined
      resumeNotFound = true
      settingsDirSource = 'fresh_not_found'
    }
  } else {
    // Each session gets its own unique directory to avoid JSONL cross-talk.
    const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
    settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
  }

  // The last guard of a resume: even with a whole map of compact links the id can be
  // behind the real end of the chain (the watcher stopped before the CLI, a race on
  // the map, two writers). The CLI would then fork the file at an old point, and a
  // part of the chat and the console would be gone after a restart. So the newest file
  // of the chain is resumed: the very one that the watcher will follow.
  if (config.resumeConversationId) {
    const newest = await startupStep(signal, 'Finding latest conversation', () =>
      resolveNewestInChain(settingsDir, config.resumeConversationId!),
    )
    if (newest && newest !== config.resumeConversationId) {
      infoLog('Resume: newer file in chain — resuming tip', { requested: config.resumeConversationId, tip: newest })
      recordCompactLink(config.resumeConversationId, newest) // repairs the map
      config.resumeConversationId = newest
    }
  }

  // A conversation that spans engines (conversation/manifest.ts): the client
  // holds the logical id, whose settings directory has the manifest. The
  // engine runs the active segment, in that segment's own directory.
  // An engine switch starts the new segment's session before the
  // conversation moves to it: its own fresh directory, no manifest lookup.
  const chat = config.segmentStart
    ? undefined
    : (config.conversation ??
      (config.resumeConversationId ? { id: config.resumeConversationId, dir: settingsDir } : undefined))
  let manifest = chat ? loadManifest(chat.dir) : null
  // Without its manifest a chat of several engines looks like a Claude one:
  // Claude would start on the shared log, and the resume repair and the user's
  // resume hooks would rewrite it.
  if (chat && !manifest) {
    if (hasManifest(chat.dir)) throw new UnreadableManifestError()
    manifest = await startupStep(signal, 'Restoring the list of engines', () => recoverManifest(chat, signal))
  }
  if (config.segmentStart) {
    settingsDir = config.segmentStart.settingsDir
    fs.mkdirSync(settingsDir, { recursive: true })
    config.resumeConversationId = config.segmentStart.resume
    resumeNotFound = false
    settingsDirSource = config.segmentStart.resume ? 'reuse' : 'fresh'
  }
  // An internal switch already selected a native segment. A legacy row in
  // its transcript can look like Claude even when the target is Codex or
  // Antigravity. Only infer the engine for an ordinary standalone resume.
  const current = manifest && activeSegment(manifest)
  const resumeId = config.resumeConversationId
  const selected = config.segmentStart ? config.engine : current?.engine
  const engine = selected ?? (resumeId ? resumedEngine(settingsDir, resumeId) : null) ?? engineOrLegacy(config.engine)
  if (config.engine && config.engine !== engine) {
    config.model = undefined
    config.effort = undefined
  }
  config.engine = engine
  return {
    requestedResumeId,
    settingsDir,
    resumeNotFound,
    settingsDirSource,
    manifest,
    current,
    resumeId,
    engine,
  }
}

export function sessionPlacement(sessionId: string, placed: PlacedConversation): SessionPlacement {
  const { manifest, current, resumeId, settingsDir } = placed
  return {
    settingsDir: manifest?.dir ?? settingsDir,
    sessionId,
    conversationId: manifest?.id ?? resumeId,
    engine: placed.engine,
    nativeTranscript: current ? nativeTranscriptPath(current) : null,
    transcript: manifest
      ? unifiedLogPath({ id: manifest.id, dir: manifest.dir })
      : resumeId
        ? transcriptPathOf(settingsDir, resumeId)
        : null,
    conversation: !!manifest,
    resumeNotFound: placed.resumeNotFound,
  }
}
/** Engine of the transcript a resume continues; null when there is none. A
 *  transcript of an engine this server does not run is refused: continuing it
 *  on Claude would hand the chat to the wrong engine. */
function resumedEngine(settingsDir: string, conversationId: string): AgentEngineId | null {
  let engine: ReturnType<typeof transcriptEngine>
  try {
    engine = transcriptEngine(nativeTranscriptPath({ settingsDir, nativeId: conversationId })!)
  } catch {
    return null
  }
  if (engine !== null && typeof engine === 'object') throw new UnknownEngineError(engine.unknown)
  return engine
}
