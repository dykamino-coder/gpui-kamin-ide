// A ChatGPT chat whose server cannot write for a while: codex sends an event
// once, so what the disk refused must reach the transcript later.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexSessionBinding } from './codex-session-binding'

let home: string
let transcript: string
let emit: (event: AgentEvent) => void
let binding: CodexSessionBinding
const send = vi.fn()
const open = vi.fn()

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-journal-'))
  transcript = path.join(home, 'project', 't1.jsonl')
  send.mockClear()
  const session = { id: 's1', engine: 'codex', settingsDir: home, ws: { readyState: 1, send, bufferedAmount: 0 } }
  const agent = {
    conversationId: () => 't1',
    events: {
      subscribe: (listener: typeof emit) => {
        emit = listener
        return () => {}
      },
    },
    subagents: { subscribe: () => () => {}, ids: [] },
    stop: vi.fn(async () => {}),
    running: false,
  }
  binding = new CodexSessionBinding(session as never, agent as never, {} as never, transcript, undefined, {
    open,
  } as never)
})
afterEach(() => {
  binding.dispose()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
})

const answer = (id: string) =>
  emit({ kind: 'message.assistant', threadId: 't1', turnId: 'u1', id, text: `answer ${id}`, at: 1 } as AgentEvent)
const answers = () => {
  const file = fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8') : ''
  return [...file.matchAll(/answer (\w+)/g)].map((match) => match[1])
}
const block = () => fs.writeFileSync(path.dirname(transcript), 'a file where the folder has to be')
const unblock = () => fs.rmSync(path.dirname(transcript))
const errors = () =>
  send.mock.calls.map(([frame]) => JSON.parse(String(frame))).filter((f) => f.type === 'session:error')

it('writes the answers when the disk is back, in order, and tells the person once', async () => {
  block()
  answer('a')
  answer('b')
  expect(errors()).toEqual([
    { type: 'session:error', fatal: false, error: expect.stringContaining('cannot save this chat now') },
  ])
  await expect(binding.replaceThread(undefined)).rejects.toThrow('cannot save this chat now')
  expect(open).not.toHaveBeenCalled()

  unblock()
  await vi.waitFor(() => expect(answers()).toEqual(['a', 'b']), 3_000)
  answer('c')
  await vi.waitFor(() => expect(answers()).toEqual(['a', 'b', 'c']))
})

it('writes them before the end of the chat is over', async () => {
  block()
  answer('a')
  answer('b')
  const stopped = binding.stop('session destroyed')
  unblock()
  await stopped
  expect(answers()).toEqual(['a', 'b'])
})
