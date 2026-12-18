// The session wire of an opening frame (session:create, session:resume): a
// client the server cannot read is refused with a typed session error.
import { agreeWire } from '@kamin/bridge-contracts/wire-versions'
import { sendFrameNow } from './session-wire'

/** True when the client's wire was refused; the refusal is on its socket. */
export function refuseWire(
  ws: { readyState: number; send(data: string, written?: (error?: Error) => void): void },
  offered: unknown,
): boolean {
  const agreed = agreeWire('session', offered)
  if (agreed.ok) return false
  sendFrameNow(ws, {
    type: 'session:error',
    error: agreed.refusal.message,
    fatal: true,
    retry: false,
    wireRefused: agreed.refusal,
  })
  return true
}
