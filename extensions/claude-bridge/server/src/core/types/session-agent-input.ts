import type { PrepareSubmission } from '../pty/cli-submission-state'
import type { RetiredSubmissions } from '../pty/session-exit-queue'
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'

/** Input side of a session driven by a non-PTY engine (codex app-server).
 *  session-io delegates to it instead of writing a terminal. */
export interface SessionAgentInput {
  /** Keep the engine's workspace description aligned with the host tool gate. */
  setWorkspacePermission?(mode: ChatPermissionPolicy): void
  /** A whole user message; the engine sends receipts itself, carrying
   *  `userText` (what the user wrote, without Bridge's hidden context).
   *  `prepare` builds what the model gets, when the message goes. */
  submit(text: string, submissionId?: string, userText?: string, prepare?: PrepareSubmission): void
  /** Show cached engine status without submitting a model turn. */
  showStatus?(text: string, submissionId?: string): void
  /** Raw terminal input. Only Ctrl+C (interrupt) has a meaning; false = ignored. */
  input(data: string): boolean
  /** Re-send the engine's live turn state to a newly attached client: an edge
   *  sent while no client was attached is otherwise lost for good. */
  replay?(): void
  /** Work in progress that keeps the chat awake (idle hibernation); null = idle. */
  liveWork?(): 'turn' | 'submission' | null
  /** The chat's action on a message that waits for the turn's end (steer, cancel); a reason when it cannot. */
  action?(id: string, action: string): string | undefined
  /** Messages the engine has not taken yet. */
  readonly queue?: {
    /** Escape: those that wait for the turn's end go back to their senders (their ids). */
    returnAll(): string[]
    /** The session ends: every one goes back. */
    close(): void
    /** Another engine takes the chat over. */
    retire(): RetiredSubmissions
  }
}
