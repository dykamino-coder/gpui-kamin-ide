import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { openPage, runtimeHost, signIn } from './fixtures/runtime-host.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

for (const human of [false, true]) test(`browser → workspace → host ${human ? 'human wait' : 'individual release'} preserves its peer`, async t => {
  const { root, home, tmp, cleanup, upstreamUrl } = await runtimeHost(t, 'human')
  const { ready, child, exited } = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup, { mode: 'browser' })
  const { page, frames, events } = await openPage(await signIn(ready.origin), cleanup)
  const send = (frame: unknown) => page.send(JSON.stringify(frame))
  const generation = 'human-route'
  const ids = Array.from({ length: 32 }, (_, index) => index + 1)
  for (const id of ids) send({ kind: 'invoke', id, generation, channel: 'read-clipboard', args: [] })
  const effects: any[] = []
  for (const id of ids) {
    const frame = await waitFrame(frames, events, frame => frame.channel === 'workspace:effect' &&
      !effects.some(effect => effect.id === frame.args[0].id), `clipboard effect ${id}`)
    effects.push(frame.args[0])
    if (!human) continue
    send({ kind: 'send', channel: 'workspace:effect-state', args: [frame.args[0].id, true] })
    await waitFrame(frames, events, frame => frame.kind === 'invoke-human-wait' && frame.id === id &&
      frame.generation === generation && frame.waiting === true, `human wait for ticket ${id}`)
  }
  if (human) {
    send({ kind: 'send', channel: 'workspace:effect-state', args: [effects[1].id, false] })
    await waitFrame(frames, events, frame => frame.kind === 'invoke-human-wait' && frame.id === 2 &&
      frame.waiting === false, 'human answer resumes machine time')
  }
  send({ kind: 'invoke-release', id: 1, generation })
  await waitFrame(frames, events, frame => frame.channel === 'workspace:effect-cancel' &&
    frame.args[0] === effects[0].id, 'release closes the owned browser dialog')
  send({ kind: 'invoke', id: 33, generation, channel: 'read-clipboard', args: [] })
  const replacement = await waitFrame(frames, events, frame => frame.channel === 'workspace:effect' &&
    !effects.some(effect => effect.id === frame.args[0].id), 'released effect frees one of 32 slots')
  send({ kind: 'send', channel: 'workspace:effect-result', args: [replacement.args[0].id, 'replacement'] })
  const replaced = await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 33, 'replacement reply')
  assert.equal(replaced.result, 'replacement')
  for (let index = 1; index < effects.length; index++) {
    send({ kind: 'send', channel: 'workspace:effect-result', args: [effects[index].id, `clipboard ${index}`] })
  }
  const peer = await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 2, 'surviving peer reply')
  assert.equal(peer.ok, true)
  assert.equal(peer.result, 'clipboard 1')
  send({ kind: 'invoke', id: 34, generation, channel: 'get-version', args: [] })
  await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 34, 'post-release barrier')
  assert.equal(page.readyState, WebSocket.OPEN)
  assert.equal(frames.some(frame => frame.kind === 'invoke-reply' && frame.id === 1), false)
  page.terminate()
  child.send('shutdown')
  assert.deepEqual(await exited, [0, null])
})
