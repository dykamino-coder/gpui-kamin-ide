import { expect, it, vi } from 'vitest'
import { h, makeSession, socket } from './session-ws-hibernation.test-support'
import { sendToClient } from './session-io'

async function queuedRefresh() {
  const idleSince = new Date(Date.now() - 10_500)
  const original = makeSession('s-old', socket, { lastActivityAt: idleSince })
  h.sessions.set(original.id, original)
  h.create.mockResolvedValueOnce(original)
  await socket.message({ type: 'session:create', token: 'synthetic' })
  let grant!: () => void
  h.acquire.mockImplementationOnce(() => new Promise((resolve) => (grant = () => resolve(() => {}))))
  const replacement = makeSession('s-new', socket, { lastActivityAt: new Date() })
  h.create.mockImplementationOnce(async () => {
    h.sessions.set(replacement.id, replacement)
    return replacement
  })
  vi.mocked(sendToClient).mockClear()
  expect(h.handles.at(-1).hibernate('plugin-change')).toBe(true)
  h.sessions.delete(original.id)
  await vi.advanceTimersByTimeAsync(0)
  expect(h.acquire).toHaveBeenCalledExactlyOnceWith({ urgent: false })
  expect(sendToClient).not.toHaveBeenCalledWith(socket, expect.objectContaining({ hibernation: expect.anything() }))
  return { idleSince, replacement, grant }
}

it('replaces the process without extending the idle interval or sending a message', async () => {
  const { idleSince, replacement, grant } = await queuedRefresh()
  grant()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.handles.at(-1).awakeSessionId()).toBe(replacement.id)
  expect(replacement.lastActivityAt).toEqual(idleSince)
  expect(h.submit).not.toHaveBeenCalled()
})

it('promotes a queued plugin refresh and delivers the first message once to the replacement', async () => {
  const { idleSince, replacement, grant } = await queuedRefresh()
  h.promote.mockImplementationOnce((ticket) => {
    ticket.urgent = true
  })
  const typed = socket.message({ type: 'session:submitText', data: 'first', submissionId: 'first-id' })
  await vi.advanceTimersByTimeAsync(0)
  expect(h.promote).toHaveBeenCalledOnce()
  expect(h.submit).not.toHaveBeenCalled()
  grant()
  await typed
  expect(h.create).toHaveBeenCalledTimes(2)
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(replacement.id, 'first', 'first-id', undefined)
  expect(replacement.lastActivityAt).not.toEqual(idleSince)
})

it('does not start a replacement after the chat closes while waiting for a slot', async () => {
  const { grant } = await queuedRefresh()
  socket.close()
  grant()
  await vi.advanceTimersByTimeAsync(0)
  expect(h.create).toHaveBeenCalledOnce()
  expect(h.sessions.size).toBe(0)
})
