import { expect, it } from 'vitest'
import { FOLDER_CHANGED, FolderChanges } from './folder-change'

// A page kept across a folder switch is told about it exactly once, also when
// it was hidden during the switch or refused the first frame.

type Frame = { channel: string; args: unknown[] }
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function view(accepts = true) {
  const frames: Frame[] = []
  let ok = accepts
  return {
    frames,
    accept(value: boolean) { ok = value },
    post: (frame: Frame) => { if (ok) frames.push(frame); return Promise.resolve(ok) },
  }
}

it('tells a shown page once per switch and a page attached after the switch nothing', async () => {
  const changes = new FolderChanges<object>()
  const shown = view()
  changes.attach(shown)
  changes.deliver(shown, false, shown.post)
  expect(shown.frames).toEqual([])
  const epoch = changes.next()
  changes.deliver(shown, false, shown.post)
  changes.deliver(shown, false, shown.post)
  expect(shown.frames).toEqual([{ kind: 'event', channel: FOLDER_CHANGED, args: [epoch] }])

  const fresh = view()
  changes.attach(fresh)
  changes.deliver(fresh, false, fresh.post)
  expect(fresh.frames).toEqual([])
})

it('a page hidden during the switch learns of it when shown; one that refused is told again', async () => {
  const changes = new FolderChanges<object>()
  const hidden = view()
  const refusing = view(false)
  changes.attach(hidden)
  changes.attach(refusing)
  changes.next()
  changes.next()
  changes.deliver(hidden, true, hidden.post)
  expect(hidden.frames).toEqual([])
  changes.deliver(hidden, false, hidden.post)
  expect(hidden.frames.map(frame => frame.args)).toEqual([[2]])

  changes.deliver(refusing, false, refusing.post)
  await flush()
  refusing.accept(true)
  changes.deliver(refusing, false, refusing.post)
  expect(refusing.frames.map(frame => frame.args)).toEqual([[2]])
})
