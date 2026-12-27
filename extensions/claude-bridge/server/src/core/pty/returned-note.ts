// Bridge's hidden note in the CLI's composer. The first message after a switch carries it,
// and /rewind to that message puts the whole prompt back there, note included. The note is
// not the person's to edit, and the conversation has lost it: it leaves the composer and
// goes with the next message again.
import { CONTEXT_TAG, contextBlocks } from '../engine/context-block'
import { returnTurnContext } from '../conversation/turn-context'
import { noteLiveModelSwitch, peekModelSwitchNote } from './model-switch-note'
import type { PtySession } from '../types/pty'

/** Where Bridge's signed blocks stand in `text`. `again`: its message left the conversation
 *  (a prompt recalled from the history did not). */
export function takeNotes(session: PtySession, text: string, again: boolean): [number, number][] {
  const blocks = contextBlocks(text)
  if (again)
    for (const { start, block } of blocks) {
      // Before the words stands a command's own text; a note is inside it.
      if (start > 0) carryAgain(session, block)
      else for (const note of contextBlocks(block)) carryAgain(session, note.block)
    }
  return blocks.map(({ start, end }) => [start, end])
}

function carryAgain(session: PtySession, block: string): void {
  if (session.conversation && returnTurnContext(session.conversation, block)) return
  const note = block.replace(`<${CONTEXT_TAG}>\n`, '').replace(new RegExp(`\\n</${CONTEXT_TAG}>$`), '')
  if (!peekModelSwitchNote(session, '')?.text.includes(note)) noteLiveModelSwitch(session, note)
}
