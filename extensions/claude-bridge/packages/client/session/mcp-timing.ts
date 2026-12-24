/** Client-side durations in ms. The two optional waits are included in their
 * parent phases so an older server can still account for the entire call. */
export interface ClientTiming {
  queuedMs: number
  permissionWaitMs?: number
  toolMs: number
  taskHookMs?: number
  totalMs: number
}
