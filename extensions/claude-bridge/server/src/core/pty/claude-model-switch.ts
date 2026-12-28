// Claude's own records of an in-engine model switch: the CLI transcript is its
// own file, so a single-engine chat keeps the marker in a sidecar next to it,
// and the CLI receives the notice with the next user turn.

import { rollbackRestart } from './restart-rollback'
import { present, readIfPresent, sizeIfPresent } from '../utils/file-state'
import fs from 'node:fs'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { appendSingleEngineSwitch, formatSwitchNotice, singleEngineSwitchesPath } from '../conversation/switch-record'
import { lastUuidIn, wholeLinesEnd } from '../conversation/log-read'
import { heldNoticesPath } from './claude-held-notices'
import { noteLiveModelSwitch } from './model-switch-note'
import { deliverSwitchNative, fileSize, makeSwitch, type ModelSwitchRecording } from './model-switch-native'
import { conversationIdentityStamp } from './session-conversation-identity'
import { trySendToClient } from './session-io'

// A switch delivers one meta notice. There are no native turns to undo.
// Cursor recovery can replace the journal and its index before delivery.
// Both belong to the repaired history, even if startup later fails.
function snapshotNotices(nativeFile: string | null): () => void {
  if (!nativeFile || !present(nativeFile)) return () => {}
  const file = heldNoticesPath(nativeFile)
  const previous = readIfPresent(() => fs.statSync(file))
  const raw = readIfPresent(() => fs.readFileSync(file))
  return () => {
    const current = readIfPresent(() => fs.statSync(file))
    if (
      current &&
      previous &&
      current.ino === previous.ino &&
      current.mtimeMs === previous.mtimeMs &&
      current.size === previous.size
    )
      return
    if (raw !== undefined) fs.writeFileSync(file, raw, { mode: 0o600 })
    else if (current) fs.rmSync(file, { force: true })
  }
}

export const claudeModelSwitch: ModelSwitchRecording = {
  conversation(segment, op) {
    const nativeFile = segment.pump.file ?? nativeTranscriptPath(segment)
    const undo = op === 'sync' ? snapshotNotices(nativeFile) : undefined
    return {
      delivered(seg) {
        // The pump must not copy the delivered marker back into the log.
        if (op === 'sync' && nativeFile) seg.pump = { file: nativeFile, pos: fileSize(nativeFile) }
      },
      undo,
    }
  },

  async inPlace(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    if (!nativeFile || !present(nativeFile)) return
    const marker = makeSwitch(switched, nativeId, lastUuidIn(nativeFile))
    appendSingleEngineSwitch(nativeFile, wholeLinesEnd(nativeFile), marker)
    trySendToClient(session.ws, { type: 'jsonl:entries', ...conversationIdentityStamp(session), entries: [marker] })
    noteLiveModelSwitch(session, formatSwitchNotice(marker))
  },

  async restart(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    if (!nativeFile || !present(nativeFile)) return () => {}
    const afterByte = wholeLinesEnd(nativeFile)
    const marker = makeSwitch(switched, nativeId, lastUuidIn(nativeFile))
    const sidecarPath = singleEngineSwitchesPath(nativeFile)
    const sidecarBefore = sizeIfPresent(sidecarPath)
    const restoreNotices = snapshotNotices(nativeFile)
    let publishing = false
    const undo = () =>
      rollbackRestart({
        marker: () => {
          if (!publishing) return
          if (sidecarBefore === undefined) fs.rmSync(sidecarPath, { force: true })
          else fs.truncateSync(sidecarPath, sidecarBefore)
        },
        native: restoreNotices,
      })
    try {
      await deliverSwitchNative(
        switched.continuation,
        { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
        { entry: marker, offset: afterByte, end: afterByte },
        { conversationId: nativeId, log: nativeFile },
        'sync',
      )
      // Indexing may have changed the last row's length. Publish against that version.
      const boundary = wholeLinesEnd(nativeFile, true)
      publishing = true
      appendSingleEngineSwitch(nativeFile, boundary, marker)
      return undo
    } catch (error) {
      await undo()
      throw error
    }
  },
}
