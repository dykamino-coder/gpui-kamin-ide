import type { Cursor } from './antigravity-cursor'
import type { StepLedger } from './antigravity-step-ledger'
import { createdChild } from './antigravity-child'
import type { ContentBlock, ToolResultBlock } from '@kamin/bridge-contracts/jsonl-types'

/** Pending result at step `after`, position `k`, with extra cards in `also`. */
export type PendingCall = {
  id: string
  after: number
  k?: number
  also?: string[]
  image?: boolean | 'generator'
  agent?: boolean
}

/** A rewrite can replace just a generating step. The new ledger contains
 * only unchanged completed steps so far. The pending batch belongs to one
 * planner response: keep it if that exact response survived the rewrite. */
export function retainPendingCalls(cursor: Cursor, replayed: StepLedger): void {
  const response = cursor.calls?.[0]?.after
  if (response === undefined || !replayed.has(response)) {
    cursor.calls = []
    cursor.gaps = []
    return
  }
  cursor.gaps = cursor.gaps?.filter((index) => replayed.has(index))
}

/** The pending call a tool step at `index` answers. agy gives a response's
 *  calls the steps right after it, in call order, and writes each line when
 *  its step finishes: parallel calls may finish out of order. So the result's
 *  position — its step_index after the response, less the other steps in
 *  between — names the call, not the order of the lines. -1: no call. */
export function resultOwner(calls: PendingCall[], gaps: number[], index: number | null): number {
  if (index === null) return calls.length ? 0 : -1
  let best = -1
  calls.forEach((call, at) => {
    if (call.after >= index) return
    if (call.k === undefined) {
      if (best < 0) best = at
      return
    }
    const position = index - call.after - 1 - gaps.filter((gap) => gap > call.after && gap < index).length
    // The call at this position; if it was answered already, the latest call before it.
    if (call.k <= position && (best < 0 || (calls[best]!.k ?? -1) < call.k)) best = at
  })
  if (best >= 0) return best
  // A result with an earlier index than any position: the earliest call made before it.
  return calls.findIndex((call) => call.after < index)
}

// One result answers every card of its call (each subagent of one launch).
export function toolResults(
  ids: string[],
  result: string,
  media: ContentBlock[],
  failed: boolean,
  agent = false,
): ToolResultBlock[] {
  const asyncAgentId = agent && !failed && ids.length === 1 ? createdChild(result) : undefined
  return ids.map((tool_use_id) => ({
    ...(asyncAgentId ? { asyncAgentId } : {}),
    type: 'tool_result',
    tool_use_id,
    content: media.length ? [{ type: 'text', text: result }, ...media] : result,
    ...(failed ? { is_error: true } : {}),
  }))
}
