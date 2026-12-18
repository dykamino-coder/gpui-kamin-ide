// What codex answers a turn/steer it does not take (app-server turn_processor:
// "no active turn to steer", "expected active turn id `a` but found `b`",
// "cannot steer a review turn" / "cannot steer a compact turn").
import type { JsonRpcError } from './jsonrpc'

/** The running turn codex knew of is over: the text starts the next turn. */
export function noActiveTurn(error: JsonRpcError): boolean {
  return /no active turn to steer|expected active turn id/i.test(error.message)
}

/** codex did not take a steer into the turn that runs now (a review or
 *  compaction turn, or one it refused): the message was not delivered, it
 *  waits for the next turn. Never "uncertain": codex said no. */
export class SteerRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SteerRefused'
  }
}
