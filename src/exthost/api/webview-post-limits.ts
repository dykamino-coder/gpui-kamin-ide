// Bounds for one document, the shared webview queue and each delivery frame.
export const MAX_MESSAGE_BYTES = 1_048_576
export const MAX_PENDING_BYTES = 16_777_216
export const MAX_OWNER_BYTES = 4_194_304
export const MAX_FRAME_POSTS = 8
export const MAX_FRAME_BYTES = 12_288
export const MAX_PENDING_POSTS = 512
export const MAX_CONTROL_BYTES = 33_554_432
export const MAX_PUBLICATION_BYTES = 134_217_728
export const MAX_OWNER_PUBLICATION_BYTES = 67_108_864

const MAX_MODAL_BYTES = 4_096
const MODAL_SLOTS = 32

/** Keep small modal updates ordered even when a different page consumes all
 * ordinary slots. Terminal frames have their own guarantee in the queue. */
export function reservesModalSlot(channel: string, bytes: number, pending: number): boolean {
  return channel === "kamin:webview:modal" && bytes <= MAX_MODAL_BYTES && pending < MAX_PENDING_POSTS + MODAL_SLOTS
}
