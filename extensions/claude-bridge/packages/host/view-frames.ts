// Frames a view does not need: console output it does not draw, and a chat
// state it already holds.
//
// One two-word Haiku turn sent 62 frames to the KaminIDE chat page (live
// 11.12): 25 console frames, which no chat page draws (only the Console panel
// mounts a terminal; the chat reads the output only for the prompt-glyph guess
// of a CLI without hooks), and 13 submission plus 7 activity frames, most of
// them the same capability and the same hook state again, because the server
// restates both on every change of the CLI's state. The console output arrives
// about every 100 ms, so batching it per frame would merge almost nothing.
//
// A state frame is skipped only when the view was last given the very same
// state of that chat and nothing since could have changed what the page made
// of it: a frame of another kind for that chat, a message from the page (a
// send sets the prompt busy on the page), a refused or withheld delivery, a
// hidden or caught-up view all start the view's record over, so the next state
// frame goes to it again. A catch-up carries the latest state of every chat.

/** Console output: the frames only a view drawing a console needs. */
export const CONSOLE_OUTPUT = 'pty-output'

/** Frames of a chat that leave its activity and capability as the page holds
 *  them: transcript, stream, console output and usage. */
const NEUTRAL = new Set([
  'pty-output', 'streaming-entry', 'streaming-delta', 'streaming-status', 'jsonl-display', 'jsonl-entries',
  'jsonl-subagent-entries', 'jsonl-status', 'jsonl:boundaries-result', 'jsonl:older-page', 'session:usage',
  'session:cost',
])

/** The fields of a capability statement; one with any other field (`known`,
 *  a state) is a receipt or a snapshot and always goes. */
const CAPABILITY_FIELDS = new Set(['type', 'sessionId', 'id', 'capable', 'retryable'])

type Kind = 'activity' | 'capability'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Which restatable state a frame carries, if any. */
export function stateKind(channel: string, payload: unknown): Kind | undefined {
  const p = record(payload)
  if (!p) return undefined
  // Only the hooks' state: the terminal-title fallback depends on when it comes.
  if (channel === 'session:activity') return p.hookDriven === true ? 'activity' : undefined
  if (channel !== 'session:submission' || p.id !== '' || typeof p.capable !== 'boolean') return undefined
  return Object.keys(p).every(key => CAPABILITY_FIELDS.has(key)) ? 'capability' : undefined
}

export class ViewFrames<V extends object> {
  /** Per view and chat, the state frames it was last given. */
  private held = new WeakMap<V, Map<string, Map<Kind, string>>>()
  /** Chats whose CLI reports its state by hooks: their pages ignore console output. */
  private hooked = new Set<string>()

  /** What a frame says about its chat, before it goes to any view. */
  observe(channel: string, args: readonly unknown[]): void {
    const tabId = args[0]
    if (typeof tabId !== 'string') return
    const payload = record(args[1])
    if (channel === 'session:activity' && payload?.hookDriven === true) this.hooked.add(tabId)
    // As the page does: a new process or a closed chat starts on the terminal again.
    else if (channel === 'pty-exit' || channel === 'tab:closed' || (channel === 'session-restarted' && payload?.inPlace !== true)) {
      this.hooked.delete(tabId)
    }
  }

  /** Whether a view that draws no console needs this chat's output: only a
   *  chat without hooks, whose page still guesses the prompt from it. */
  outputNeeded(tabId: unknown): boolean {
    return typeof tabId !== 'string' || !this.hooked.has(tabId)
  }

  /** Whether `view` must be given this frame; records the state it is given. */
  admit(view: V, channel: string, args: readonly unknown[]): boolean {
    const tabId = args[0]
    if (typeof tabId !== 'string') {
      // A tab list or a workspace snapshot can drop or reset any chat.
      if (channel.startsWith('tab:') || channel.startsWith('workspace:')) this.forget(view)
      return true
    }
    const kind = stateKind(channel, args[1])
    const chats = this.held.get(view)
    if (!kind) {
      if (NEUTRAL.has(channel)) return true
      const held = chats?.get(tabId)
      // A receipt can make the prompt ready on the page; the capability stays.
      if (channel === 'session:submission' || channel === 'session:activity') held?.delete('activity')
      else chats?.delete(tabId)
      return true
    }
    let byChat = chats
    if (!byChat) this.held.set(view, byChat = new Map())
    let held = byChat.get(tabId)
    if (!held) byChat.set(tabId, held = new Map())
    const value = JSON.stringify(args.slice(1))
    if (held.get(kind) === value) return false
    held.set(kind, value)
    return true
  }

  /** The view may hold anything now: its next state frames all go. */
  forget(view: V): void {
    this.held.delete(view)
  }
}
