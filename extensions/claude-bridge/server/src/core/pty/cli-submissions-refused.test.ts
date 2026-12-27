// A UserPromptSubmit hook refuses a message: the CLI's transcript says so, and
// the message goes back to its sender with the hook's reason (INC-2026-0243).
// The mod's own answer names no reason, and no deadline may speak before the record.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blockedPrompt, stoppedPrompt, unquotedEnding } from '@kamin/bridge-submissions/fixtures'
import { fixture } from './cli-mod-module.test-support'

const REFUSED = 'Not sent: a hook blocked it. Refused by the test hook'
const DROP = { drop: 'the prompt was not taken' }

let read: boolean
let dir: string
beforeEach(() => {
  read = true
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-refused-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** A chat whose CLI runs its prompt hooks until `answer` is called. */
async function chat() {
  const file = path.join(dir, 'chat.jsonl')
  const f = await fixture(true, {
    jsonlWatcher: { getFilePath: () => file, readSince: () => read },
  } as unknown as Parameters<typeof fixture>[1])
  const answers: Array<(result: object) => void> = []
  f.submit.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
  await f.tick()
  const send = async (
    id: string,
    text: string,
    prepared?: () => { text: string; accepted(): void; released(): void },
  ) => {
    const calls = f.submit.mock.calls.length
    expect(f.control!.submit(text, id, text, prepared)).toBe(true)
    await vi.waitFor(async () => {
      await f.tick()
      expect(f.submit.mock.calls.length).toBe(calls + 1)
    })
  }
  const drop = async () => {
    answers.shift()!(DROP)
    await Promise.resolve()
    await f.tick()
    await f.tick()
  }
  return {
    ...f,
    file,
    send,
    drop,
    stores: (...rows: object[]) => f.control!.transcript(rows as never),
    states: (id: string) => f.frames.filter((frame) => frame.id === id).map((frame) => frame.state),
    last: (id: string) => f.frames.findLast((frame) => frame.id === id) as Record<string, unknown> | undefined,
  }
}

it.each(['the record', 'the answer of the mod'])(
  'returns a refused message with the reason, %s first',
  async (first) => {
    const f = await chat()
    await f.send('m1', 'refuse me')
    const record = () => f.stores(blockedPrompt('refuse me', 'r1', Date.now()))
    if (first === 'the record') record()
    await f.drop()
    if (first !== 'the record') record()
    expect(f.last('m1')).toMatchObject({ state: 'cancelled', rejected: true, text: 'refuse me', warning: REFUSED })
    expect(f.states('m1')).not.toContain('uncertain')
    // Read again after a restart of the watcher, the record answers nothing more.
    const frames = f.frames.length
    record()
    expect(f.frames.slice(frames)).toEqual([])
  },
)

// While the hooks of an entered prompt run the CLI shows itself at work; not for one of the plugin's,
// which goes past the person's draft.
it.each([
  ['entered', 'working'],
  ["past the person's draft", 'idle'],
] as const)('waits for a hook longer than any silence limit: %s', async (way, status) => {
  const f = await chat()
  if (way !== 'entered') f.run('prompt.change', { text: 'mine', origin: { kind: 'keys' } })
  await f.send('slow', 'refuse me')
  for (let passed = 0; passed < 45; passed += 5) {
    f.pass(5000)
    await f.tick()
    expect(f.transport.healthy()).toBe(true)
    f.control!.nativeStatus(status)
  }
  expect(f.states('slow').at(-1)).toBe('sending')
  await f.drop()
  f.stores(blockedPrompt('refuse me', 'r1', Date.now()))
  expect(f.last('slow')).toMatchObject({ rejected: true, warning: REFUSED })
  expect(f.states('slow')).not.toContain('uncertain')
})

it('calls it unconfirmed only when the transcript, read past the answer, holds no record', async () => {
  const f = await chat()
  read = false
  await f.send('lost', 'refuse me')
  await f.drop()
  const look = () => f.control!.nativeStatus('idle')
  f.pass(60_000)
  await f.tick()
  look()
  expect(f.states('lost').at(-1)).toBe('sending')
  read = true
  look()
  expect(f.last('lost')).toMatchObject({ state: 'uncertain' })
  // The record can still come: it is the answer the sender was told to look for.
  f.stores(blockedPrompt('refuse me', 'r1', Date.now()))
  expect(f.last('lost')).toMatchObject({ state: 'cancelled', rejected: true, warning: REFUSED })
})

it('takes the message sent again for a new one', async () => {
  const f = await chat()
  await f.send('m1', 'same words')
  const refusal = blockedPrompt('same words', 'r1', Date.now())
  f.stores(refusal)
  await f.drop()
  await f.send('m2', 'same words')
  f.stores(refusal)
  expect(f.states('m2').at(-1)).toBe('sending')
  const row = {
    type: 'user',
    uuid: 'u2',
    timestamp: new Date(Date.now()).toISOString(),
    message: { content: 'same words' },
  }
  f.stores(row)
  expect(f.last('m2')).toMatchObject({ state: 'read', uuid: 'u2' })
  expect(f.last('m1')).toMatchObject({ rejected: true })
})

it('confirms a message the hook stopped but the chat keeps', async () => {
  const f = await chat()
  await f.send('kept', 'stop after me')
  const row = {
    type: 'user',
    uuid: 'u1',
    timestamp: new Date(Date.now()).toISOString(),
    message: { content: 'stop after me' },
  }
  await f.drop()
  f.stores(row, stoppedPrompt('s1', Date.now()))
  expect(f.last('kept')).toMatchObject({ state: 'read', uuid: 'u1' })
  expect(f.states('kept')).not.toContain('cancelled')
})

it.each(['the record', 'the answer of the mod'])(
  'gives an end without a quote to the message turned away, %s first',
  async (first) => {
    const f = await chat()
    await f.send('m1', 'dropped by a plugin')
    const record = () =>
      f.stores(unquotedEnding('d1', Date.now(), { kind: 'dropped_by_hook', reason: 'plugin says no' }))
    if (first === 'the record') {
      record()
      expect(f.states('m1').at(-1)).toBe('sending')
    }
    await f.drop()
    if (first !== 'the record') record()
    expect(f.last('m1')).toMatchObject({ rejected: true, warning: 'Not sent: a plugin dropped it. plugin says no' })
  },
)

it('gives back what was prepared for the message, not only its text', async () => {
  const f = await chat()
  const accepted = vi.fn()
  const released = vi.fn()
  await f.send('m1', 'question', () => ({ text: 'question', accepted, released }))
  await f.drop()
  f.stores(blockedPrompt('question', 'r1', Date.now()))
  expect(released).toHaveBeenCalledOnce()
  expect(accepted).not.toHaveBeenCalled()
})

it('returns it when the CLI ends before the watcher read the record', async () => {
  const f = await chat()
  await f.send('m1', 'refuse me')
  fs.writeFileSync(f.file, JSON.stringify(blockedPrompt('refuse me', 'r1', Date.now())) + '\n')
  f.control!.close()
  expect(f.last('m1')).toMatchObject({ state: 'cancelled', rejected: true, warning: REFUSED })
})
