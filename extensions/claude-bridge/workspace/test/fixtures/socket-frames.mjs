/** The host's frames in one socket message: a snapshot's small frames share one. */
export function framesOf(payload) {
  const frame = JSON.parse(payload.toString())
  return frame.kind === 'pack' ? frame.frames : [frame]
}