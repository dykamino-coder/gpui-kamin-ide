// A chat asks its person and waits. Closing the tab ends the session, but it
// answers nothing: the question comes back with the chat, and its answer wakes
// the chat. Real host process, real sockets on both sides.
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

const CHAT = '00000000-0000-4000-8000-000000000001'
const QUESTIONS = [
  { header: 'Color', question: 'Which color?', options: [{ label: 'Blue', description: 'calm' }, { label: 'Red' }] },
  { question: 'How many?', options: ['One', 'Two'] },
]
const PLAN = {
  requestId: 'plan', toolName: 'ExitPlanMode', message: '# Plan\n\n1. Write the file',
  requestedSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['default', 'acceptEdits'] } } },
}

/** A Bridge server that runs one session per socket until it is told to end it. */
async function server(cleanup: Array<() => Promise<void>>) {
  const http = createServer((request, response) => { request.resume(); response.end('{"ok":true}') })
  const wss = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    for (const socket of wss.clients) socket.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const frames: any[] = [], events = new EventEmitter()
  let live: WebSocket | undefined, started = 0, running = false
  wss.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    const say = (value: object) => socket.send(JSON.stringify(value))
    if (frame.type === 'session:resume') {
      // A session that runs goes to the client that opens its chat last.
      if (running && live !== socket) live!.close(4003, 'Session reattached from another client')
      else started++
      live = socket
      running = true
      const sessionId = `session-${started}`
      say({ type: 'session:created', sessionId, engine: 'claude', sessionEndProtocol: 1 })
      say({ type: 'session:conversation-id', sessionId, conversationId: frame.conversationId })
    }
    if (frame.type === 'session:end') {
      running = false
      say({ type: 'session:closed', sessionId: `session-${started}`, outcome: 'success' })
    }
    frames.push(frame); events.emit('frame')
  }))
  return {
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}`,
    /** Its sessions end with it, and their clients come back to a new one. */
    restart() {
      running = false
      for (const socket of wss.clients) socket.terminate()
    },
    count: (type: string) => frames.filter(frame => frame.type === type).length,
    say: (frame: object) => live!.send(JSON.stringify(frame)),
    heard: (match: (frame: any) => boolean, label: string) => waitFrame(frames, events, match, label),
    messages: () => frames.filter(frame => frame.type === 'session:submitText').map(frame => frame.data as string),
  }
}

async function workspace(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-questions-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home); fs.mkdirSync(tmp)
  const cleanup: Array<() => Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const upstream = await server(cleanup)
  /** The host of one machine; its state is its own. */
  async function start(machine = 'home') {
    const own = path.join(root, machine)
    fs.mkdirSync(own, { recursive: true })
    return startRuntimeProcess(machine === 'home' ? root : own, tmp, machine === 'home' ? home : own, upstream.url, cleanup as never)
  }
  async function open(runtime?: Awaited<ReturnType<typeof start>>) {
    runtime ??= await start()
    const { origin } = runtime.ready
    const login = await fetch(origin + '/auth/login', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/bridge',
      { headers: { Origin: origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] } })
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    let id = 0
    const seen = (match: (frame: any) => boolean, label: string) => waitFrame(frames, events, match, label)
    const send = (channel: string, ...args: unknown[]) => socket.send(JSON.stringify({ kind: 'send', channel, args }))
    const invoke = async (channel: string, ...args: unknown[]) => {
      const requestId = ++id
      socket.send(JSON.stringify({ kind: 'invoke', id: requestId, generation: 'questions', channel, args }))
      const reply = await seen(frame => frame.kind === 'invoke-reply' && frame.id === requestId, channel)
      assert.equal(reply.ok, true, channel)
      return reply.result
    }
    const card = async (channel: string, tab: string) =>
      (await seen(frame => frame.channel === channel && frame.args[0] === tab, `${channel} in ${tab}`)).args[1]
    return { send, invoke, card, seen,
      /** The chat as the person opens it from the list. */
      async chat() {
        const tab = await invoke('session:resume', { cwd: root, conversationId: CHAT }) as string
        await seen(frame => frame.channel === 'connection-state-changed' && frame.args[0] === tab && !!frame.args[1].sessionId, 'the open chat')
        return tab
      },
      async close(tab: string) {
        send('tab:close', tab)
        await seen(frame => frame.channel === 'tab:closed' && frame.args[0] === tab, 'the closed tab')
      },
      async stop() {
        socket.close()
        runtime.child.send('shutdown')
        await runtime.exited
      } }
  }
  return { upstream, open, start }
}

/** The page got no such card by the time the host has answered it. */
const noCard = (page: { card(channel: string, tab: string): Promise<unknown>; invoke(channel: string): Promise<unknown> }, tab: string) =>
  assert.rejects(Promise.race([page.card('ask-user-question', tab), page.invoke('tab:list').then(() => { throw new Error('no card') })]), /no card/)

test('a question outlives its tab and the host, and its answer goes to the same chat', async t => {
  const { upstream, open } = await workspace(t)
  let page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  const asked = await page.card('ask-user-question', tab)
  await page.close(tab)
  await upstream.heard(frame => frame.type === 'session:end', 'the end of the session')

  tab = await page.chat()
  assert.deepEqual(await page.card('ask-user-question', tab), asked, 'the card is the same one, with its text and choices')
  await page.stop()
  page = await open()
  assert.deepEqual(await page.invoke('tab:list').then(tabs => tabs.map((it: any) => it.id)), [tab])
  page.send('workspace:sync')
  assert.deepEqual(await page.card('ask-user-question', tab), asked, 'a host that starts again shows it too')

  page.send('ask-user-response', asked.requestId, 'Color: Blue\nHow many: Two', tab)
  await page.card('ask-user-resolved', tab)
  await upstream.heard(frame => frame.type === 'session:submitText', 'the answer')
  assert.deepEqual(upstream.messages(), ['You asked: Which color?\nYou asked: How many?\nMy answer: Color: Blue\nHow many: Two'])

  await page.close(tab)
  tab = await page.chat()
  await noCard(page, tab)
})

test('a chat closed before the server restarts still asks, and hears the answer once', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  const asked = await page.card('ask-user-question', tab)
  await page.close(tab)
  await upstream.heard(frame => frame.type === 'session:end', 'the end of the session')
  upstream.restart()
  tab = await page.chat()
  assert.deepEqual(await page.card('ask-user-question', tab), asked)
  page.send('ask-user-response', asked.requestId, 'Blue', tab)
  page.send('ask-user-response', asked.requestId, 'Blue', tab)
  await page.card('ask-user-resolved', tab)
  await upstream.heard(frame => frame.type === 'session:submitText', 'the answer')
  // The server goes away again before it says that it has the message.
  const resumed = upstream.count('session:resume')
  upstream.restart()
  await page.close(tab)
  tab = await page.chat()
  assert.ok(upstream.count('session:resume') > resumed)
  await noCard(page, tab)
  assert.equal(upstream.messages().length, 1)
})

test('a question answered on one page goes from the other', async t => {
  const { upstream, open, start } = await workspace(t)
  const runtime = await start()
  const first = await open(runtime), second = await open(runtime)
  let tab = await first.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  await first.card('ask-user-question', tab)
  await first.close(tab)
  tab = await first.chat()
  const [{ requestId }] = await Promise.all([first.card('ask-user-question', tab), second.card('ask-user-question', tab)])
  second.send('ask-user-response', requestId, 'Blue', tab)
  assert.deepEqual((await first.card('ask-user-resolved', tab)).requestId, requestId)
  first.send('ask-user-response', requestId, 'Red', tab)
  await first.invoke('tab:list')
  await upstream.heard(frame => frame.type === 'session:submitText', 'the answer')
  assert.deepEqual(upstream.messages().map(text => text.split('My answer: ')[1]), ['Blue'])
})

test('a client that takes the chat over takes its question too', async t => {
  const { upstream, open, start } = await workspace(t)
  const here = await open(), there = await open(await start('other'))
  const call = { type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } }
  const mine = await here.chat()
  upstream.say(call)
  const { requestId } = await here.card('ask-user-question', mine)
  const theirs = await there.chat()
  assert.equal((await here.card('ask-user-resolved', mine)).requestId, requestId, 'the card is gone here')
  // The server offers the call to the client that has the session now (mcp-call-report.ts).
  upstream.say(call)
  const again = await there.card('ask-user-question', theirs)
  here.send('ask-user-response', requestId, 'Red', mine)
  await here.invoke('tab:list')
  there.send('ask-user-response', again.requestId, 'Blue', theirs)
  const answer = await upstream.heard(frame => frame.type === 'mcp:response', 'the result of the call')
  assert.match(JSON.stringify(answer.result), /Blue/)
  assert.equal(upstream.count('mcp:response'), 1)
  assert.deepEqual(upstream.messages(), [])
  // Closed here afterwards, the chat has no question left to bring back.
  await here.close(mine)
  await noCard(here, await here.chat())
})

const row = (type: string, content: unknown, uuid: string) => ({ type, uuid, message: { role: type, content } })
const CALL = row('assistant', [{ type: 'tool_use', id: 'toolu', name: 'mcp__user-tools__AskUserQuestion', input: { questions: QUESTIONS } }], 'call')
const MOVED_ON = row('user', 'Never mind the question', 'next')

test('a question goes when the person writes something else to its chat', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  const { requestId } = await page.card('ask-user-question', tab)
  await page.close(tab)
  tab = await page.chat()
  await page.card('ask-user-question', tab)
  upstream.say({ type: 'jsonl:entries', entries: [CALL], replay: true })
  upstream.say({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  upstream.say({ type: 'jsonl:entries', entries: [MOVED_ON] })
  assert.deepEqual(await page.card('ask-user-resolved', tab), { requestId })
  await page.close(tab)
  await noCard(page, await page.chat())
})

test('a question whose chat went on elsewhere goes with the history', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  const { requestId } = await page.card('ask-user-question', tab)
  await page.close(tab)
  tab = await page.chat()
  await page.card('ask-user-question', tab)
  upstream.say({ type: 'jsonl:entries', entries: [CALL, MOVED_ON], replay: true })
  upstream.say({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  assert.deepEqual(await page.card('ask-user-resolved', tab), { requestId })
})

test('a chat is in the history of every page before its tab closes', async t => {
  const { open, start } = await workspace(t)
  const runtime = await start()
  const page = await open(runtime), other = await open(runtime)
  assert.deepEqual(await other.invoke('session:get-saved'), [])
  const tab = await page.chat()
  for (const one of [page, other]) await one.seen(frame => frame.channel === 'saved-sessions:changed', 'the change of the list')
  await page.close(tab)
  assert.deepEqual((await other.invoke('session:get-saved')).map((chat: any) => chat.conversationId), [CHAT])
})

test('a deleted chat leaves no question behind', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'mcp:call', requestId: 'ask', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
  await page.card('ask-user-question', tab)
  await page.close(tab)
  assert.deepEqual(await page.invoke('session:delete-data', CHAT), { ok: true })
  tab = await page.chat()
  await noCard(page, tab)
})

test('a plan turned down after its tab closed is told to the chat', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'elicitation:request', ...PLAN, askedAt: 1_700_000_000_000 })
  await page.card('elicitation-request', tab)
  await page.close(tab)
  tab = await page.chat()
  await page.card('elicitation-request', tab)
  page.send('elicitation-response', PLAN.requestId, 'deny', undefined, tab)
  await page.card('elicitation-resolved', tab)
  await upstream.heard(frame => frame.type === 'session:submitText', 'the refusal')
  assert.match(upstream.messages()[0]!, /^You proposed this plan:\n# Plan[\s\S]+I do not approve the plan\./)
})

test('a plan outlives its tab, and its approval goes to the same chat', async t => {
  const { upstream, open } = await workspace(t)
  const page = await open()
  let tab = await page.chat()
  upstream.say({ type: 'elicitation:request', ...PLAN, askedAt: 1_700_000_000_000 })
  const asked = await page.card('elicitation-request', tab)
  await page.close(tab)
  tab = await page.chat()
  const again = await page.card('elicitation-request', tab)
  assert.deepEqual(again, asked)
  assert.deepEqual([again.message, again.requestedSchema], [PLAN.message, PLAN.requestedSchema])
  page.send('elicitation-response', PLAN.requestId, 'accept', {}, tab)
  await page.card('elicitation-resolved', tab)
  await upstream.heard(frame => frame.type === 'session:submitText', 'the approval')
  assert.match(upstream.messages()[0]!, /^You proposed this plan:\n# Plan[\s\S]+I approve the plan\./)
})
