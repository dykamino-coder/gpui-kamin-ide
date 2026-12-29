import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { returnSessionQueue } from './cli-control-registry'
import { SessionCliControl } from './session-cli-control'
import { closeSessionQueues } from './session-exit-queue'
import { submitTextToSession } from './session-io'
import { readClientFrame } from './session-wire'
import { deliveryGates } from './submission-expansion'

function held() {
  const submit = vi.fn()
  const frames: { rejected?: boolean; text?: string; restore?: { text: string } }[] = []
  const session = {
    engine: 'claude',
    id: 's',
    state: 'running',
    agentInput: { submit },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
  } as unknown as PtySession
  const gate = Promise.withResolvers<void>()
  deliveryGates.set(session, gate.promise)
  async function release() {
    expect(submit).not.toHaveBeenCalled()
    deliveryGates.delete(session)
    gate.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    return submit.mock.calls.map(([text]) => text)
  }
  return { session, frames, release }
}

it.each([undefined, ''])('keeps two sends while permission changes, submissionId=%j', async (submissionId) => {
  const { session, frames, release } = held()
  for (const data of ['first', 'second']) {
    const raw = JSON.stringify({ type: 'session:submitText', data, submissionId })
    const msg = readClientFrame(session.ws, raw, session.id, vi.fn())
    if (!msg || msg === 'unparseable' || msg.type !== 'session:submitText') throw Error('not a valid submission')
    expect.soft(msg.submissionId).toBeUndefined()
    submitTextToSession(session, msg.data, msg.submissionId, msg.submissionContext)
  }
  expect(await release()).toEqual(['first', 'second'])
  expect(frames.filter((f) => f.rejected)).toEqual([])
})

it.each(['identified', 'anonymous', 'mixed', 'anonymous first'])(
  'Escape during a permission hold returns only identified sends: %s',
  async (mode) => {
    const { session, frames, release } = held()
    if (mode === 'anonymous first') submitTextToSession(session, 'hello')
    if (mode !== 'anonymous') submitTextToSession(session, 'tracked', 'm')
    if (mode === 'mixed' || mode === 'anonymous') submitTextToSession(session, 'hello')
    expect(returnSessionQueue(session, false)).toEqual(mode === 'anonymous' ? [] : ['m'])
    expect(returnSessionQueue(session, false)).toEqual([])
    expect(await release()).toEqual(mode === 'identified' ? [] : ['hello'])
    const restored = frames.filter((f) => f.rejected).map((f) => f.restore?.text ?? f.text)
    expect(restored).toEqual(mode === 'anonymous' ? [] : ['tracked'])
  },
)

it.each(['stop', 'exit'])('only session exit invalidates anonymous sends after Escape: %s', async (action) => {
  const { session, release } = held()
  const control = new SessionCliControl(session)
  try {
    submitTextToSession(session, 'tracked', 'first')
    submitTextToSession(session, 'one')
    submitTextToSession(session, 'tracked again', 'second')
    submitTextToSession(session, 'two')
    expect(returnSessionQueue(session, false)).toEqual(['first', 'second'])
    control.returnQueue(false, 'Stopped before the prompt became ready')
    if (action === 'exit') closeSessionQueues(session)
    expect(await release()).toEqual(action === 'exit' ? [] : ['one', 'two'])
  } finally {
    if (action !== 'exit') control.close()
  }
})
