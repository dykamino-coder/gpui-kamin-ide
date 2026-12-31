// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { applyShellOperation, defaultShellState, type ShellOperation } from '@kamin/bridge-contracts/workspace-shell'

const host = vi.hoisted(() => ({
  events: new Map<string, (value?: unknown) => void>(),
  sent: [] as { operation: ShellOperation; answer: (value: unknown) => void; refuse: (error: Error) => void }[],
}))
vi.mock('../../lib/bridge-transport', () => ({
  sub: (channel: string, listener: (value?: unknown) => void) => { host.events.set(channel, listener); return () => {} },
  invShown: (_channel: string, operation: ShellOperation) => new Promise((answer, refuse) => { host.sent.push({ operation, answer, refuse }) }),
}))
import { workspaceOnline } from '../../signals/connection'
import { connectShell, shellError, shellState, updateShell } from './state'

let revision = 100
const move = (slot: 'main' | 'right'): ShellOperation => ({ type: 'move', panel: 'console', slot })
/** The layout the host has after these operations. */
const layout = (...operations: ShellOperation[]) => ({ ...operations.reduce(applyShellOperation, defaultShellState()), revision: ++revision })
const slot = () => Object.entries(shellState.value.panels).find(([, panels]) => panels.includes('console'))![0]

beforeEach(async () => {
  workspaceOnline.value = true
  connectShell()
  host.sent.pop()!.answer(layout())
  await Promise.resolve()
  host.sent.length = 0
})

it('keeps what was chosen without a connection, and saves it when it is back', async () => {
  workspaceOnline.value = false
  updateShell(move('right'))
  host.sent.pop()!.refuse(new Error('not sent'))
  await vi.waitFor(() => expect(slot()).toBe('right'))
  expect(shellError.value).toBe('')
  workspaceOnline.value = true
  host.events.get('bridge:reconnected')!()
  // The snapshot of the host comes before the answer: nothing jumps.
  host.events.get('workspace:shell:state')!(layout())
  expect(slot()).toBe('right')
  expect(host.sent.map(({ operation }) => operation)).toEqual([move('right')])
  host.sent[0]!.answer(layout(move('right')))
  await Promise.resolve()
  host.events.get('workspace:shell:state')!(layout(move('main')))
  expect(slot()).toBe('main')
})

it('a refusal of the host takes only its own change back', async () => {
  updateShell(move('right'))
  updateShell({ type: 'sidebar', visible: false })
  host.sent[0]!.refuse(new Error('Disk full'))
  await vi.waitFor(() => expect(shellError.value).toContain('Disk full'))
  expect(slot()).toBe('bottom')
  expect(shellState.value.sidebarVisible).toBe(false)
})
