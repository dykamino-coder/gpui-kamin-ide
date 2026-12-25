// What may notify the person (a toast, a desktop notice), the same for every
// engine. Only four things do:
//   - the chat needs a decision: a question, a permission or plan approval;
//   - a turn ended: it finished, or an engine error ended it;
//   - the session or the connection to it was lost;
//   - a background task the person started finished.
// Everything else stays in the chat. A tool call that failed or was denied is
// one of the turn's steps: the agent sees the result and goes on, and the turn
// shows it in its fold ("N failed").

export type AttentionReason = 'decision' | 'turn-ended' | 'connection-lost' | 'task-finished'

export type ChatOccurrence =
  | { kind: 'question' }
  | { kind: 'approval' }
  | { kind: 'turn-end'; status: 'completed' | 'failed' | 'interrupted' }
  | { kind: 'session-lost' }
  | { kind: 'connection-lost' }
  | { kind: 'background-task'; startedByPerson: boolean; finished: boolean }
  | { kind: 'tool-call'; status: string }

/** Why an occurrence notifies the person, or null when it does not. */
export function attentionFor(occurrence: ChatOccurrence): AttentionReason | null {
  switch (occurrence.kind) {
    case 'question':
    case 'approval':
      return 'decision'
    // The person stopped it: nothing to tell them.
    case 'turn-end':
      return occurrence.status === 'interrupted' ? null : 'turn-ended'
    case 'session-lost':
    case 'connection-lost':
      return 'connection-lost'
    case 'background-task':
      return occurrence.startedByPerson && occurrence.finished ? 'task-finished' : null
    case 'tool-call':
      return null
  }
}
