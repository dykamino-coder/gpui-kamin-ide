// Claude takes a message sent during its turn into a queue of its own process.
// When the process dies there, the transcript says whether the chat has it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fixture } from './cli-mod-module.test-support'

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-exit-'))
  file = path.join(dir, 'chat.jsonl')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const row = (uuid: string, content: string, at: number) =>
  JSON.stringify({
    type: 'user',
    uuid,
    timestamp: new Date(at).toISOString(),
    message: { role: 'user', content },
  }) + '\n'

/** A running turn, and a message the module handed to the CLI during it. */
async function steered(transcript: string | null) {
  const f = await fixture(true, {
    jsonlWatcher: { getFilePath: () => transcript },
  } as unknown as Parameters<typeof fixture>[1])
  f.turn('turn-1')
  await f.tick()
  await f.tick()
  expect(f.control!.submit('and this too', 'm1')).toBe(true)
  await vi.waitFor(async () => {
    await f.tick()
    expect(f.submit).toHaveBeenCalledWith({ text: 'and this too', asUser: true, wait: false })
  })
  const from = f.frames.length
  return { ...f, exit: () => (f.control!.close(), f.frames.slice(from).filter((frame) => frame.id === 'm1')) }
}

it('returns a message the CLI had only in memory, once', async () => {
  fs.writeFileSync(file, row('u1', 'first question', Date.now() - 5_000))
  const f = await steered(file)
  expect(f.exit()).toEqual([
    expect.objectContaining({ state: 'cancelled', rejected: true, text: 'and this too', cutIn: true }),
  ])
  expect(f.exit().filter((frame) => frame.state === 'cancelled')).toHaveLength(1)
})

it('confirms a message whose row the watcher had not read yet', async () => {
  const f = await steered(file)
  fs.writeFileSync(file, row('u1', 'first question', Date.now() - 5_000) + row('u2', 'and this too', Date.now()))
  expect(f.exit()).toEqual([expect.objectContaining({ state: 'read', uuid: 'u2' })])
})

it('finds the row behind a long tail', async () => {
  const f = await steered(file)
  const long = row('big', 'x'.repeat(700_000), Date.now())
  fs.writeFileSync(file, row('u1', 'old', Date.now() - 300_000) + row('u2', 'and this too', Date.now()) + long)
  expect(f.exit()).toEqual([expect.objectContaining({ state: 'read', uuid: 'u2' })])
})

it.each([
  ['no transcript is known', null],
  ['the transcript cannot be read', 'missing.jsonl'],
])('leaves the decision to the user when %s', async (_, name) => {
  const f = await steered(name && path.join(dir, name))
  expect(f.exit()).toEqual([expect.objectContaining({ state: 'uncertain', text: 'and this too' })])
})
