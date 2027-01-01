// A page that comes back to the screen is given what it missed, and KaminADE keeps
// its old picture away until that is drawn. The text of a console is not part of it:
// the page asks for it then, and the terminal reads it in its own time.
import { activeTabId } from './tabs'
import { consoleWhole } from './terminal-cold'
import { onTerminalRead, terminalRegistry } from './terminal-registry'

/** Out of reach of the server the last text is better than none. */
const LATE_MS = 1_500

/** The console on the screen, if there is one, has all its text. */
function drawn(): boolean {
  const tab = activeTabId.peek()
  const entry = tab ? terminalRegistry.get(tab) : undefined
  return !tab || !entry || (consoleWhole(tab) && !entry.writing && !entry.pendingOutput.length)
}

/** What the picture of this page still waits for; undefined: nothing. */
export function consoleToCome(): Promise<void> | undefined {
  if (drawn()) return undefined
  return new Promise(resolve => {
    const end = (): void => { clearTimeout(timer); stop(); resolve() }
    const timer = setTimeout(end, LATE_MS)
    const stop = onTerminalRead(() => { if (drawn()) end() })
  })
}
