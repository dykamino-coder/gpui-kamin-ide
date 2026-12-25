// The dashboard feed's wire: commands:subscribe names it (absent: 1, a 1.0.182
// dashboard), the init snapshot carries the server's. A number this server
// cannot read gets the typed refusal, which the dashboard shows, and the close.
import { encodeDashboardFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { agreeWire } from '@kamin/bridge-contracts/wire-versions'
import type { FeedSocket } from './dashboard-feed'
import { sendFeed } from './feed-writes'

/** Whether the subscribing dashboard's wire was refused (the socket is then closing). */
export function feedWireRefused(
  ws: FeedSocket & { close(code: number, reason: string): void },
  offered: unknown,
): boolean {
  const wire = agreeWire('dashboard', offered)
  if (wire.ok) return false
  sendFeed(ws, encodeDashboardFrame({ type: 'wire-refused', refusal: wire.refusal, timestamp: Date.now() }))
  ws.close(4002, 'Dashboard wire refused')
  return true
}
