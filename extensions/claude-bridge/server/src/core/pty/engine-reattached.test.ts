import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { parseSessionStatus } from '@kamin/bridge-contracts/session-usage'
import { sessionUsagePublisher } from './usage-publisher'
import { claudeReattached } from './engine-reattached'

vi.mock('./claude-permissions', () => ({ publishClaudePermissions: vi.fn() }))
vi.mock('./codex-bindings', () => ({ codexBinding: vi.fn() }))
const send = vi.hoisted(() => vi.fn())
vi.mock('./session-io', () => ({ sendToClient: send }))

it('replays the latest Claude usage to the new socket, refreshing account limits', () => {
  const session = { id: 'claude-chat', ws: {} } as PtySession
  const publisher = sessionUsagePublisher(session)
  const usage = parseSessionStatus({ context: { used_percentage: 42, size: 200000 } })!
  let plan = 'before'
  const options = { transform: (snapshot: typeof usage) => ({ ...snapshot, plan }) }
  publisher.publish(usage, options)
  publisher.publish({ ...usage, observedAt: 'later' }, options)
  expect(send).toHaveBeenCalledTimes(1)
  session.ws = {} as PtySession['ws']
  plan = 'after'
  claudeReattached!(session, 'bound')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith(session.ws, {
    type: 'session:usage',
    sessionId: session.id,
    usage: { ...usage, observedAt: 'later', plan: 'after' },
  })
})
