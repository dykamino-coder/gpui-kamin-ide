// Claude's own records of an in-engine model switch: the CLI transcript is its
// own file, so a single-engine chat keeps the marker in a sidecar next to it,
// and a delivery into it is undone by truncating it back.

import fs from 'node:fs'
import { nativeTranscriptPath } from '../conversation/conversation'
import { appendSingleEngineSwitch, formatSwitchNotice, singleEngineSwitchesPath } from '../conversation/switch-record'
import { lastUuidIn, wholeLinesEnd } from '../conversation/unified-log'
import { heldNoticesPath } from './claude-held-notices'
import { noteLiveModelSwitch } from './model-switch-note'
import { deliverSwitchNative, fileSize, makeSwitch, type ModelSwitchRecording } from './model-switch-native'
import { conversationIdentityStamp } from './session-conversation-identity'
import { trySendToClient } from './session-io'

interface FileSnapshot {
  size: number
  /** Bridge's own files next to the transcript; null: there was none. */
  sidecars: Array<{ file: string; raw: Buffer | null }>
}

function snapshotFile(nativeFile: string | null): FileSnapshot | null {
  if (!nativeFile || !fs.existsSync(nativeFile)) return null
  const sidecars = [`${nativeFile}.bridge-sync.json`, heldNoticesPath(nativeFile)].map((file) => {
    try {
      return { file, raw: fs.readFileSync(file) }
    } catch {
      return { file, raw: null }
    }
  })
  return { size: fileSize(nativeFile), sidecars }
}

function restoreFile(nativeFile: string | null, snap: FileSnapshot | null): void {
  if (!nativeFile || !snap) return
  try {
    if (fs.existsSync(nativeFile)) fs.truncateSync(nativeFile, snap.size)
    for (const { file, raw } of snap.sidecars) {
      if (raw !== null) fs.writeFileSync(file, raw, { mode: 0o600 })
      else fs.rmSync(file, { force: true })
    }
  } catch {
    /* best effort */
  }
}

export const claudeModelSwitch: ModelSwitchRecording = {
  conversation(segment, op) {
    const nativeFile = segment.pump.file ?? nativeTranscriptPath(segment)
    const snap = op === 'sync' ? snapshotFile(nativeFile) : null
    return {
      delivered(seg) {
        // The pump must not copy the delivered marker back into the log.
        if (op === 'sync' && nativeFile) seg.pump = { file: nativeFile, pos: fileSize(nativeFile) }
      },
      undo() {
        if (op === 'sync') restoreFile(nativeFile, snap)
      },
    }
  },

  async inPlace(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    if (!nativeFile || !fs.existsSync(nativeFile)) return
    const marker = makeSwitch(switched, nativeId, lastUuidIn(nativeFile))
    appendSingleEngineSwitch(nativeFile, wholeLinesEnd(nativeFile), marker)
    trySendToClient(session.ws, { type: 'jsonl:entries', ...conversationIdentityStamp(session), entries: [marker] })
    noteLiveModelSwitch(session, formatSwitchNotice(marker))
  },

  async restart(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    if (!nativeFile || !fs.existsSync(nativeFile)) return () => {}
    const afterByte = wholeLinesEnd(nativeFile)
    const marker = makeSwitch(switched, nativeId, lastUuidIn(nativeFile))
    const sidecarPath = singleEngineSwitchesPath(nativeFile)
    const sidecarBefore = fileSize(sidecarPath)
    const snap = snapshotFile(nativeFile)
    appendSingleEngineSwitch(nativeFile, afterByte, marker)
    const delivered = await deliverSwitchNative(
      switched.continuation,
      { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
      { entry: marker, offset: afterByte, end: afterByte },
      { conversationId: nativeId, log: nativeFile },
      'sync',
    )
    return () => {
      try {
        if (fs.existsSync(sidecarPath)) fs.truncateSync(sidecarPath, sidecarBefore)
      } catch {
        /* best effort */
      }
      if (delivered) restoreFile(nativeFile, snap)
    }
  },
}
