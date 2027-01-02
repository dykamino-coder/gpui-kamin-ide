// A page of the history that a browser asks for while its chat connects, or over a
// connection that goes. Real host process, real sockets on both sides; the server refuses
// a page before it has accepted the session, as the real one does.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { openPage, runtimeHost, signIn } from './fixtures/runtime-host.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

const CHAT = '00000000-0000-4000-8000-000000000001'

test('a page asked while the chat connects leaves the start alone and comes over the connection that holds', async t => {
  const { root, home, tmp, cleanup, upstream, upstreamUrl } = await runtimeHost(t, 'page-before-session')
  const resumes: WebSocket[] = [], asked: Array<{ socket: WebSocket; beforePos: number }> = [], events = new EventEmitter()
  const accepted = new Set<WebSocket>()
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (frame.type === 'session:resume') resumes.push(socket)
    if (frame.type === 'jsonl:segment-request') {
      asked.push({ socket, beforePos: frame.beforePos })
      if (!accepted.has(socket)) socket.send(JSON.stringify({ type: 'session:error', error: 'Not authenticated' }))
    }
    events.emit('frame')
  }))
  const count = (list: unknown[], length: number, what: string) => waitFrame([list], events, all => all.length >= length, what)
  const accept = (at: number) => {
    accepted.add(resumes[at]!)
    resumes[at]!.send(JSON.stringify({ type: 'session:created', sessionId: `session-${at}`, engine: 'claude' }))
  }

  const runtime = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const { page, frames, events: arrived } = await openPage(await signIn(runtime.ready.origin), cleanup)
  let id = 0
  const invoke = async (channel: string, ...args: unknown[]) => {
    const requestId = ++id
    page.send(JSON.stringify({ kind: 'invoke', id: requestId, generation: 'page-before-session', channel, args }))
    return (await waitFrame(frames, arrived, frame => frame.kind === 'invoke-reply' && frame.id === requestId, channel)).result
  }

  const tab = await invoke('session:resume', { cwd: root, conversationId: CHAT, engine: 'claude' })
  await count(resumes, 1, 'the resume')
  page.send(JSON.stringify({ kind: 'send', channel: 'jsonl:load-older', args: [tab, 3000, 400] }))
  await invoke('tab:get-active') // The host has read the request.
  assert.equal(asked.length, 0, 'nothing is asked before the session is accepted')
  accept(0)
  await count(asked, 1, 'the page after the session')
  assert.equal(resumes.length, 1, 'the chat started once')

  // The connection goes with the request on it.
  resumes[0]!.terminate()
  await count(resumes, 2, 'the next resume')
  assert.equal(asked.length, 1)
  accept(1)
  await count(asked, 2, 'the page over the next connection')
  assert.equal(asked[1]!.socket, resumes[1])
  resumes[1]!.send(JSON.stringify({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 3000, nextPos: 2000, endPos: 3000, bytesRead: 1000,
    records: [{ type: 'user', uuid: 'older', _pos: 2000, message: { role: 'user', content: 'hello' } }] }))
  const answer = await waitFrame(frames, arrived, frame => frame.channel === 'jsonl:older-page' && frame.args[0] === tab, 'the older page')
  assert.equal(answer.args[1].records[0].uuid, 'older')
  assert.equal(resumes.length, 2)
})
