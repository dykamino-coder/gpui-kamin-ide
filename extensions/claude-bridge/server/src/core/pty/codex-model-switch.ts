// Codex's records of an in-engine model switch: a single-engine chat's
// transcript is Bridge's projection of the thread, so the marker goes there
// and to the open thread before its next turn. `setModel` never restarts.

import { formatSwitchNotice } from '../conversation/switch-record'
import { noteLiveModelSwitch } from './model-switch-note'
import { deliverSwitchNative, makeSwitch, type ModelSwitchRecording } from './model-switch-native'
import { codexBinding } from './codex-bindings'

export const codexModelSwitch: ModelSwitchRecording = {
  async inPlace(session, nativeId, switched) {
    const binding = codexBinding(session)
    const marker = makeSwitch(switched, nativeId)
    binding?.appendSwitchMarker(marker)
    const delivered = await deliverSwitchNative(
      switched.continuation,
      { engine: switched.engine, nativeId, settingsDir: session.settingsDir, model: switched.toModel },
      { entry: marker, offset: 0, end: 0 },
      { conversationId: nativeId, log: binding?.transcriptPath ?? '' },
      'syncOpen',
    )
    if (!delivered) noteLiveModelSwitch(session, formatSwitchNotice(marker))
  },
}
