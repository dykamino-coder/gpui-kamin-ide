import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { repairJsonlTail } from './jsonl-repair'
import { finishClaudeAnswer } from './claude-unfinished'
import { interruptedTurn, withBridgeNotices } from './restart-notice'
import { streamDelta, streamEntry, forgetStream } from './stream-delivery'

let dir: string
let file: string
let session: PtySession
const list = Array.from({ length: 46 }, (_, i) => `${i + 1}. Word ${i} 🌱\n`).join('')
const prompt = { type: 'user', uuid: 'u', message: { role: 'user', content: 'count' } }
const answer = (text: string, id = 'msg_a') => ({
  type: 'assistant',
  uuid: 'stream-' + id,
  message: { role: 'assistant', id, content: [{ type: 'text', text }] },
  __streaming: true,
})
const read = () =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row) as JsonlEntry)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-'))
  file = path.join(dir, 'native.jsonl')
  fs.writeFileSync(file, JSON.stringify(prompt) + '\n')
  session = {
    id: 's',
    cliConversationId: 'native',
    settingsDir: dir,
    ws: { readyState: 1, bufferedAmount: 0, send: vi.fn() },
    agentInput: { liveWork: () => 'turn' },
    jsonlWatcher: { getFilePath: () => file },
  } as unknown as PtySession
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it.each(['chat_closed', 'app_closed', 'server_restart', 'computer_away'] as const)(
  'keeps a growing list for native resume and replay after %s',
  async (reason) => {
    streamEntry(session, answer(''))
    for (const appendText of list.split(/(?<=\n)/))
      streamDelta(session, { kind: 'text', appendText, msgId: 'msg_a', blockIdx: 0 })
    streamEntry(session, { ...answer('unshown-secret', 'side'), isSidechain: true })
    streamEntry(session, {
      ...answer('', 'tools'),
      message: {
        id: 'tools',
        content: [
          { type: 'thinking', thinking: 'unshown-secret' },
          { type: 'tool_use', input: 'unshown-secret' },
        ],
      },
    })
    const save = interruptedTurn(session, reason)!
    forgetStream(session, 'msg_a')
    finishClaudeAnswer(session)
    finishClaudeAnswer(session)
    save()
    await repairJsonlTail(file)
    const native = read()
    expect(native).toHaveLength(2)
    expect(native[1]).toMatchObject({
      type: 'assistant',
      parentUuid: 'u',
      sessionId: 'native',
      message: { id: 'msg_a', role: 'assistant', content: [{ type: 'text', text: list }] },
    })
    expect(JSON.stringify(native)).not.toMatch(/unshown-secret|streaming|interruptedByUser/)
    fs.appendFileSync(file, JSON.stringify({ ...prompt, uuid: 'next', parentUuid: native[1]!.uuid }) + '\n')
    const feed = withBridgeNotices(file, read())
    expect(feed.map((row) => row.type)).toEqual(['user', 'assistant', 'system', 'user'])
    expect(feed[2]).toMatchObject({ parentUuid: native[1]!.uuid, reason })
  },
)
it.each(['first ', 'first second'])('only appends what a last CLI flush missed after "%s"', async (text) => {
  const prior = { type: 'assistant', uuid: 'done', message: { id: 'msg_done', stop_reason: 'end_turn' } }
  fs.appendFileSync(file, JSON.stringify(prior) + '\n')
  streamEntry(session, answer('first second'))
  const save = interruptedTurn(session)!
  const { message } = answer(text)
  fs.appendFileSync(
    file,
    JSON.stringify({ type: 'assistant', uuid: 'part', message: { ...message, stop_reason: null } }),
  )
  finishClaudeAnswer(session)
  save()
  await repairJsonlTail(file)
  expect(
    read()
      .slice(2)
      .map((row) => row.message?.content)
      .flat()
      .map((b) => (typeof b === 'object' && b?.type === 'text' ? b.text : ''))
      .join(''),
  ).toBe('first second')
})
it('never writes on an ordinary exit or into a different chat', () => {
  streamEntry(session, answer('old'))
  finishClaudeAnswer(session)
  interruptedTurn(session)
  session.cliConversationId = 'another'
  finishClaudeAnswer(session)
  expect(read()).toEqual([prompt])
})
