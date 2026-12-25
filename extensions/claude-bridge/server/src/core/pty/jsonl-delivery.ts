import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { normalizeOutcome, oversizedStub, type SendOutcome, type Tagged } from './jsonl-replay'

export const REPLAY_BACKPRESSURE_RETRY_MS = 250
// First re-check delay while the client socket is over the replay high-water
// mark; doubles up to REPLAY_BACKPRESSURE_RETRY_MS.
const DRAIN_POLL_MS = 25

interface Delivery {
  send: (entries: JsonlEntry[]) => boolean | SendOutcome
  writable?: () => boolean
  live: () => boolean
  /** Runs on every check while the socket takes nothing. */
  waiting?: () => void
  delay: (ms: number) => Promise<void>
}

/** Wait until the client socket can take another frame (or the caller is no
 *  longer live). Polls a cheap probe — nothing is re-read or re-serialised. */
async function waitWritable({ writable, live, waiting, delay }: Delivery): Promise<boolean> {
  let wait = DRAIN_POLL_MS
  while (live()) {
    if (!writable || writable()) return true
    waiting?.()
    await delay(wait)
    wait = Math.min(REPLAY_BACKPRESSURE_RETRY_MS, wait * 2)
  }
  return false
}

/** Deliver a batch with backpressure. Temporary pressure waits for drain;
 *  a frame that can never fit is split by halves, and a single record that
 *  can never fit is replaced by an explicit stub — never retried forever. */
export async function deliverBatch(entries: JsonlEntry[], delivery: Delivery): Promise<boolean> {
  if (entries.length === 0) return true
  const { send, delay } = delivery
  for (;;) {
    if (!(await waitWritable(delivery))) return false
    const r = normalizeOutcome(send(entries))
    if (r === 'sent') return true
    if (r === 'oversized') {
      if (entries.length > 1) {
        const mid = entries.length >> 1
        return (await deliverBatch(entries.slice(0, mid), delivery)) && deliverBatch(entries.slice(mid), delivery)
      }
      const e = entries[0] as Tagged
      const bytes =
        typeof e._pos === 'number' && typeof e._posEnd === 'number'
          ? e._posEnd - e._pos
          : Buffer.byteLength(JSON.stringify(e), 'utf8')
      console.warn('[jsonl] record too large for one frame; sending a stub', { uuid: e.uuid, bytes })
      const stub = normalizeOutcome(send([oversizedStub(e, bytes)]))
      if (stub === 'sent' || stub === 'oversized') return true
      continue // the stub met ordinary pressure: wait and retry the record
    }
    // backpressured / closed: wait for drain (closed → live() decides).
    await delay(DRAIN_POLL_MS)
  }
}
