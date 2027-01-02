// A page that asks for a chat's history is told when what this computer has of it is sent:
// a row of the running turn can reach it first.
import { beforeEach, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ on: new Map<string, (...args: unknown[]) => void>() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { on: (channel: string, run: (...args: unknown[]) => void) => { ipc.on.set(channel, run) }, handle: () => {} },
}))
import { registerSessionHistoryIpc } from './session-history'

const replayFromMirror = vi.fn<(max: unknown, to: (channel: string) => void) => Promise<number>>()
const conn = { replayFromMirror, resendUsage: () => {}, replayJsonlToRenderer: () => {} }
registerSessionHistoryIpc({
  getTabManager: () => ({ getConnection: () => conn, listTabs: () => [] }), getMainWindow: () => null,
} as never)

const said: string[] = []
const to = (channel: string, _id?: string, status?: { answered?: boolean }) => { said.push(status?.answered ? 'answered' : channel) }
const ask = async () => {
  ipc.on.get('jsonl:request-replay')!({ to, replay: () => { said.push('memory') } }, 'tab')
  await new Promise((resolve) => setTimeout(resolve))
}
beforeEach(() => { said.length = 0 })

it('the copy on this computer is the answer: the rest does not hold the chat back', async () => {
  replayFromMirror.mockImplementation(async (_, send) => { send('copy'); return 200 })
  await ask()
  expect(said).toEqual(['copy', 'answered', 'memory'])
})

it('without a copy the answer is what memory has', async () => {
  replayFromMirror.mockResolvedValue(0)
  await ask()
  expect(said).toEqual(['memory', 'answered'])
  said.length = 0
  replayFromMirror.mockRejectedValue(new Error('unreadable'))
  await ask()
  expect(said).toEqual(['memory', 'answered'])
})
