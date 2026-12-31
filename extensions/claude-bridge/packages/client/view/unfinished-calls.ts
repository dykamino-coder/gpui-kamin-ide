// The Claude CLI answers a call that has no result with a line in brackets, and
// the bridge a call the person stopped with a line of its own: whichever comes
// first is in the journal. Both are written for the model ("check whether it took
// effect before relying on it"). The person gets what happened, in a few words.
import { STOPPED_CALL } from '../session/stopped-call.js'

const STOPPED = 'Stopped while it ran. It may have run in part.'
const LINES: readonly (readonly [start: string, line: string])[] = [
  ['call interrupted:', 'Interrupted: the chat stopped before the result came. It may have run.'],
  ['call stopped while running:', STOPPED],
  ['call not completed: your task was stopped', STOPPED],
  ['call not completed:', 'Not run: its approval got no answer.'],
  ['call did not complete: the plugin', 'Cancelled by a plugin.'],
  ['call did not complete:', 'Stopped to deliver the next message.'],
  ['call not run:', 'Not run: a new message came first.'],
  ['call skipped:', 'Not run: the turn ended first.'],
  ['call went to', 'No result came. It may have run.'],
  ['call result not in this copy:', 'The result stayed in the chat this one was copied from.'],
  ['result missing', 'The result was not recorded.'],
]
const OPENING = '[Tool '

/** Some stopped calls carry the model's longer instructions outside the
 * bracketed result. Only inspect service records and failed calls. */
export function stoppedCallNotice(text: string): string | undefined {
  if (text.length > 4096 || !text.includes('was stopped while running, not refused before it ran.')) return
  if (text.includes('No permission prompt was involved.')) return STOPPED
}

/** The words for the person in place of such a line; undefined: a real result. */
export function unfinishedCall(content: string, failed = false): string | undefined {
  if (content === `Error: ${STOPPED_CALL}`) return STOPPED
  if (content.startsWith(OPENING) && content.endsWith(']'))
    return LINES.find(([start]) => content.startsWith(start, OPENING.length))?.[1] ?? stoppedCallNotice(content)
  if (failed) return stoppedCallNotice(content)
}
