// Antigravity's records of an in-engine model switch: agy changes the model by
// restarting with `--model`, the marker goes into Bridge's projection of its
// transcript and is imported into agy's own store, whose rollback undoes it.

import { rollbackRestart } from './restart-rollback'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { appendAntigravityTranscriptMarker } from './antigravity-projection-log'
import { rollbackAntigravityImport } from './antigravity-journal'
import { deliverSwitchNative, makeSwitch, type ModelSwitchRecording } from './model-switch-native'

export const antigravityModelSwitch: ModelSwitchRecording = {
  conversation(segment, op, marker) {
    return {
      undo() {
        if (op === 'sync' && segment.nativeId) return rollbackAntigravityImport(segment.nativeId, marker.uuid)
      },
    }
  },

  async restart(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    const marker = makeSwitch(switched, nativeId)
    const undoTranscript = nativeFile ? appendAntigravityTranscriptMarker(nativeFile, marker) : () => {}
    let delivered = false
    const undo = () =>
      rollbackRestart({
        projection: undoTranscript,
        native: () => {
          if (delivered) return rollbackAntigravityImport(nativeId, marker.uuid)
        },
      })
    try {
      delivered = await deliverSwitchNative(
        switched.continuation,
        { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
        { entry: marker, offset: 0, end: 0 },
        { conversationId: nativeId, log: nativeFile ?? '' },
        'sync',
      )
      return undo
    } catch (error) {
      await undo()
      throw error
    }
  },
}
