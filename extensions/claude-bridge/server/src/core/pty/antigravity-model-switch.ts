// Antigravity's records of an in-engine model switch: agy changes the model by
// restarting with `--model`, the marker goes into Bridge's projection of its
// transcript and is imported into agy's own store, whose rollback undoes it.

import { nativeTranscriptPath } from '../conversation/conversation'
import { appendAntigravityTranscriptMarker } from './antigravity-projection-log'
import { rollbackAntigravityImport } from './antigravity-journal'
import { deliverSwitchNative, makeSwitch, type ModelSwitchRecording } from './model-switch-native'

function rollback(nativeId: string, markerUuid: string): void {
  try {
    rollbackAntigravityImport(nativeId, markerUuid)
  } catch {
    /* best effort */
  }
}

export const antigravityModelSwitch: ModelSwitchRecording = {
  conversation(segment, op, marker) {
    return {
      undo() {
        if (op === 'sync' && segment.nativeId) rollback(segment.nativeId, marker.uuid)
      },
    }
  },

  async restart(session, nativeId, switched) {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    const marker = makeSwitch(switched, nativeId)
    const undoTranscript = nativeFile ? appendAntigravityTranscriptMarker(nativeFile, marker) : () => {}
    const delivered = await deliverSwitchNative(
      switched.continuation,
      { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
      { entry: marker, offset: 0, end: 0 },
      { conversationId: nativeId, log: nativeFile ?? '' },
      'sync',
    )
    return () => {
      undoTranscript()
      if (delivered) rollback(nativeId, marker.uuid)
    }
  },
}
