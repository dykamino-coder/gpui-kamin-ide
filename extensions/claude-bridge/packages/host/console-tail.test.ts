import { expect, it, vi } from 'vitest'
import { consoleTail } from './console-tail'
import type { PageTabs } from './page-host'

it('uses a bounded local tail and never delivers late rows to another session', () => {
  let active = 'a'
  let replay!: (...args: unknown[]) => void
  const rows = [{ type: 'user', message: { content: 'first' } }]
  const connection = {
    getChatEntries: vi.fn(() => rows),
    replayFromMirror: vi.fn(async (_, emit) => { replay = emit }),
  }
  const tabs = { activeSwitch: () => ({ tabId: active }), getConnection: () => connection } as unknown as PageTabs
  const send = vi.fn()
  consoleTail(tabs, 'b', send)
  expect(connection.getChatEntries).not.toHaveBeenCalled()
  consoleTail(tabs, 'a', send)
  expect(connection.getChatEntries).toHaveBeenCalledWith(80)
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'jsonl-entries', args: ['a', rows] }))
  expect(connection.replayFromMirror).not.toHaveBeenCalled()
  connection.getChatEntries.mockReturnValue([])
  consoleTail(tabs, 'a', send)
  active = 'b'
  replay('jsonl-entries', 'a', rows)
  expect(send).toHaveBeenCalledTimes(1)
})
