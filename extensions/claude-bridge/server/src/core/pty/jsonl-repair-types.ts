export interface JsonlRepairStats {
  repaired: boolean
  droppedUnparseable: number
  droppedSynthetic: number
  relinkedParents: number
  /** Answers the CLI never finished, with the results of their tool calls. */
  droppedUnfinished: number
}

export const NO_REPAIR: JsonlRepairStats = Object.freeze({
  repaired: false,
  droppedUnparseable: 0,
  droppedSynthetic: 0,
  relinkedParents: 0,
  droppedUnfinished: 0,
}) as JsonlRepairStats

export interface TailRepairOptions {
  /** Initial tail window. */
  windowBytes?: number
  /** Upper bound the window may grow to while looking for the last finished answer. */
  maxWindowBytes?: number
}
