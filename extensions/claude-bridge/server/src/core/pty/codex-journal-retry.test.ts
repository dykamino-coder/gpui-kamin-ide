// A ChatGPT chat whose server cannot write for a while: codex sends an event
// once, so what the disk refused must reach the transcript later.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexJournal } from './codex-journal'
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

it('does not let a later selection overtake a queued answer', async () => {
  const file = path.join(home, 'held.jsonl')
  const journal = new CodexJournal(
    file,
    undefined,
    { complete: (rows) => rows, observe: vi.fn(), refused: vi.fn(), lost: vi.fn() },
    'first',
  )
  const release = await journal.hold(async () => () => {})
  const message = (turnId: string) =>
    journal.add({ kind: 'message.assistant', threadId: 't1', turnId, id: turnId, text: turnId, at: 1 } as AgentEvent)
  message('old')
  journal.setModel('second')
  message('new')
  release()
  await journal.settled(5000)
  const rows = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).message.model)
  expect(rows).toEqual(['first', 'second'])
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

it.each(['before', 'during', 'refused'])('keeps pending writes on the correct side of rewind (%s)', async (when) => {
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(pending)
  const nav = binding.navigation
  const base = { threadId: 't1', turnId: 'u1', at: 1 }
  const delayed = () => {
    emit({
      ...base,
      kind: 'tool.completed',
      id: 'shot',
      status: 'completed',
      tool: { source: 'dynamic', name: 'screenshot' },
      input: {},
      output: [{ type: 'image', url: 'https://example.invalid/p.png' }],
    } as AgentEvent)
    answer('old')
  }
  const revert = vi.fn(async () => {
    if (when !== 'before') delayed()
    if (when === 'refused') throw new Error('connection closed')
  })
  Object.assign(binding.agent, {
    history: async () => ({ data: [{ id: 'u1', status: 'completed' }] }),
    historyTurn: async () => ({ id: 'u1', items: [{ type: 'userMessage', id: 'p', clientId: 'c' }] }),
    revert,
  })
  try {
    nav.store.remember('c', { text: 'prompt', attachments: [] })
    nav.store.accepted('c', 'u1')
    emit({ ...base, kind: 'message.user', id: 'p', text: 'prompt' } as AgentEvent)
    if (when === 'before') delayed()
    const listed = await nav.run('', 'list')
    const pick = await nav.run(listed.choices![0]!.command.slice(8), 'pick')
    const confirm = pick.choices![0]!.command.slice(8)
    const result = await nav.run(confirm, 'confirm')
    release(new Response(null, { status: 404 }))
    await binding.transcripts.journal.settled(1000)
    if (when === 'refused') {
      expect(result.restore).toBeUndefined()
      expect(answers()).toEqual(['old'])
      return
    }
    if (when === 'before') {
      expect(result.detail).toContain('Wait')
      expect(revert).not.toHaveBeenCalled()
      expect(answers()).toEqual(['old'])
      expect((await nav.run(confirm, 'retry')).restore).toBeDefined()
    } else expect(result.restore).toBeDefined()
    expect(answers()).toEqual([])
    expect(fs.readFileSync(transcript, 'utf8')).not.toContain('shot')
  } finally {
    release(new Response(null, { status: 404 }))
    vi.restoreAllMocks()
  }
})
