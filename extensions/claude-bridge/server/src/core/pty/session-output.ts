// A session's console output: each chunk goes to its readers, to the ring kept
// for a client that attaches again, and to the attached client.
import type { PtySession } from '../types/pty'
import { measuredOutput } from './chunk-stats'
import { disposePtyWork } from './pty-work'
import { sessionCliControl } from './session-cli-control'
import { reportConsoleActivity } from './session-output-activity'
import { outputBatches } from './session-output-batches'
import { recordConsoleApiErrors } from './session-output-errors'
import { keepConsoleOutput } from './session-output-ring'

export function attachOutputDebounce(session: PtySession): void {
  session.outputDebounce?.dispose()
  let disposed = false
  const { pty } = session
  const { add, end, ...batches } = outputBatches(session)

  session.outputDebounce = {
    ...batches,
    dispose() {
      if (disposed) return
      disposed = true
      end()
      subscription.dispose()
      disposePtyWork(pty)
    },
  }

  const subscription = pty.onData(
    measuredOutput(session, (data: string) => {
      if (disposed) return
      sessionCliControl(session)?.output()
      sessionCliControl(session)?.parser.feed(data)
      recordConsoleApiErrors(session, data)
      reportConsoleActivity(session, data)
      keepConsoleOutput(session, data)
      // Detached output is recovered through the bounded ring and explicit resize.
      if (session.detachedAt || session.ws.readyState !== 1) batches.reset()
      else add(data)
    }),
  )
}
