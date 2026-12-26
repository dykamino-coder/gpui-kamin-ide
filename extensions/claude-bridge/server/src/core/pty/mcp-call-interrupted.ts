import { STOPPED_CALL } from '@kamin/bridge-client/transcript'

/** Abort reason of a tool call the user stopped (Stop button or the CLI's
 *  `notifications/cancelled`). Distinguishes an interrupt from a dropped request. */
export class McpCallInterrupted extends Error {
  constructor() {
    super(STOPPED_CALL)
    this.name = 'McpCallInterrupted'
  }
}
