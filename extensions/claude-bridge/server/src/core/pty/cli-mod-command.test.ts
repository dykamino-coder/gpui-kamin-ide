import { expect, it, vi } from 'vitest'
import { promptCommand, settleAcks, type Pending } from './cli-mod-command'

function waiting() {
  const fallback = vi.fn()
  const stopped = vi.fn()
  const uncertain = vi.fn()
  const prompt: Pending = { ...promptCommand(1, 'submit', 'text', fallback, vi.fn(), 'm'), claimed: true, stopped }
  const abort: Pending = { command: { id: 2, kind: 'abort', turnId: 't' }, claimed: true, fallback }
  const pending = new Map([prompt, abort].map((item) => [item.command.id, item]))
  return { pending, prompt, fallback, stopped, uncertain }
}

it('sends a prompt another way only when the CLI said it never took it', () => {
  const f = waiting()
  settleAcks(f.pending, [{ id: 1, rejected: true, stopped: true }], f.uncertain)
  expect(f.stopped).toHaveBeenCalledOnce()
  expect(f.uncertain).not.toHaveBeenCalled()
  const g = waiting()
  settleAcks(g.pending, [{ id: 1, rejected: true }], g.uncertain)
  expect(g.stopped).not.toHaveBeenCalled()
  expect(g.uncertain).toHaveBeenCalledExactlyOnceWith('m')
})

it('hands a refused abort to its fallback', () => {
  const f = waiting()
  settleAcks(f.pending, [{ id: 2, rejected: true }, { id: 9 }], f.uncertain)
  expect(f.fallback).toHaveBeenCalledOnce()
  expect(f.pending.size).toBe(1)
})
