// The events of a BridgeSession: state, receipts, replies and turns, raw
// frames, and the errors its listeners throw. A listener that throws is
// reported; the session's own work goes on.
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import type { ServerFrame } from '../transport/frames.js'
import { SessionReceipts, type ActionRefusal } from './receipts.js'
import { SessionReplies, type AssistantReply, type TurnChange } from './replies.js'
import type { SessionState } from './session-types.js'
import { Channel, reportListenerError, type Unsubscribe } from './util.js'

export abstract class SessionEvents {
  private readonly faults = new Channel<unknown>(() => {})
  protected readonly fault = (error: unknown) => (this.faults.size ? this.faults.emit(error) : reportListenerError(error))
  protected readonly states = new Channel<SessionState>(this.fault)
  protected readonly receipts = new SessionReceipts(this.fault)
  protected readonly frames = new Channel<ServerFrame>(this.fault)
  protected abstract readonly replies: SessionReplies
  onState(listener: (state: SessionState) => void): Unsubscribe {
    return this.states.on(listener)
  }
  /** Every row change: server receipts and rows this client returned or holds. */
  onReceipt(listener: (update: SubmissionUpdate) => void): Unsubscribe {
    return this.receipts.on(listener)
  }
  /** A row action the server refused (`close-dialog` on a dialog that changed). */
  onActionRefused(listener: (refusal: ActionRefusal) => void): Unsubscribe {
    return this.receipts.onActionRefused(listener)
  }
  /** The engine's replies: streaming ones as they grow, then the committed one (`final`). */
  onReply(listener: (reply: AssistantReply) => void): Unsubscribe {
    return this.replies.onReply(listener)
  }
  /** A turn started or ended. */
  onTurn(listener: (turn: TurnChange) => void): Unsubscribe {
    return this.replies.onTurn(listener)
  }
  /** Every server frame this session took, after it handled it (never one of
   *  another session or conversation, nor the core's own). */
  onMessage(listener: (frame: ServerFrame) => void): Unsubscribe {
    return this.frames.on(listener)
  }
  /** Errors thrown by this session's listeners (else they go to console.error). */
  onListenerError(listener: (error: unknown) => void): Unsubscribe {
    return this.faults.on(listener)
  }
}
