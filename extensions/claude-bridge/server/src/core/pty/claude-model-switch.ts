// Claude's own records of an in-engine model switch: the CLI transcript is its
// own file, so a single-engine chat keeps the marker in a sidecar next to it,
// and a delivery into it is undone by truncating it back.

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

interface FileSnapshot {
  size: number
  /** Bridge's own files next to the transcript; null: there was none. */
  sidecars: Array<{ file: string; raw: Buffer | null; previous?: fs.Stats }>
}

function snapshotFile(nativeFile: string | null): FileSnapshot | null {
  if (!nativeFile) return null
  const size = sizeIfPresent(nativeFile)
  if (size === undefined) return null
  const sidecars = [`${nativeFile}.bridge-sync.json`, heldNoticesPath(nativeFile)].map((file) => ({
    file,
    previous: readIfPresent(() => fs.statSync(file)),
    raw: readIfPresent(() => fs.readFileSync(file)) ?? null,
  }))
  return { size, sidecars }
}

function restoreFile(nativeFile: string | null, snap: FileSnapshot | null): void {
  if (!nativeFile || !snap) return
  rollbackRestart({
    transcript: () => {
      if (fileSize(nativeFile) > snap.size) fs.truncateSync(nativeFile, snap.size)
    },
    ...Object.fromEntries(
      snap.sidecars.map(({ file, raw, previous }, i) => [
        'sidecar' + i,
        () => {
          // Sidecars are replaced by rename. Leave an untouched generation alone,
          // including the file whose failed read triggered rollback.
          const current = readIfPresent(() => fs.statSync(file))
          if (
            current &&
            previous &&
            current.ino === previous.ino &&
            current.mtimeMs === previous.mtimeMs &&
            current.size === previous.size
          )
            return
          if (raw !== null) fs.writeFileSync(file, raw, { mode: 0o600 })
          else if (current) fs.rmSync(file, { force: true })
        },
      ]),
    ),
  })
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
    const snap = snapshotFile(nativeFile)
    if (!snap) throw new Error('Claude transcript disappeared before the model switch')
    const undo = () =>
      rollbackRestart({
        marker: () => {
          if (sidecarBefore === undefined) fs.rmSync(sidecarPath, { force: true })
          else fs.truncateSync(sidecarPath, sidecarBefore)
        },
        native: () => restoreFile(nativeFile, snap),
      })
    try {
      appendSingleEngineSwitch(nativeFile, afterByte, marker)
      await deliverSwitchNative(
        switched.continuation,
        { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
        { entry: marker, offset: afterByte, end: afterByte },
        { conversationId: nativeId, log: nativeFile },
        'sync',
      )
      return undo
    } catch (error) {
      undo()
      throw error
    }
  },
}
