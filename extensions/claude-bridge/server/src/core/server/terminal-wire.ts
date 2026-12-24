// The console socket's wire: the first frame names it (absent: 1, a 1.0.182
// console). Only a console that named one gets the answer, which an older
// console could not read; a number this server cannot read is refused with an
// error frame every console shows, carrying the typed refusal, and the close.
import { sendTerminalFrame, type FrameSocket, type TerminalClientFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { agreeWire } from '@kamin/bridge-contracts/wire-versions'

/** Whether a console frame may be served; the first one settles the wire. */
export function consoleWire(ws: FrameSocket & { close(code: number, reason: string): void }) {
  let agreed: boolean | null = null
  return (frame: TerminalClientFrame): boolean => {
    if (agreed !== null) return agreed
    const offered = (frame as { wire?: unknown }).wire
    const wire = agreeWire('console', offered)
    agreed = wire.ok
    if (!wire.ok) {
      sendTerminalFrame(ws, { type: 'error', data: wire.refusal.message, refusal: wire.refusal })
      ws.close(4002, 'Console wire refused')
    } else if (offered !== undefined) sendTerminalFrame(ws, { type: 'wire', wire: wire.version })
    return agreed
  }
}
