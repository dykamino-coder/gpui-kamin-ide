//! Прерванная запись не должна уносить с собой целую запись журнала.
import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { readJournalCursor } from './claude-journal-cursor'
import { repairJsonlTail } from './jsonl-repair'
let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-write-'))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})
const user = (uuid: string, parentUuid: string | null) =>
  JSON.stringify({ type: 'user', uuid, parentUuid, message: { role: 'user', content: 'hi' } }) + '\n'

it.each(['short', 'zero', 'error'])('publishes only complete repairs after a %s write', async (kind) => {
  const head = user('p1', null)
  const original =
    head +
    JSON.stringify({
      type: 'assistant',
      uuid: 's',
      parentUuid: 'p1',
      message: { id: 'invalid', model: '<synthetic>' },
    }) +
    '\n' +
    user('u', 's')
  const file = path.join(home, 'chat.jsonl')
  fs.writeFileSync(file, original)
  const open = fsp.open
  let injected = false
  vi.spyOn(fsp, 'open').mockImplementation(async (name, flags, mode) => {
    const h = await open(name, flags, mode)
    if (flags === 'r+' && String(name).startsWith(file)) {
      const write = h.write.bind(h)
      const spy = vi.spyOn(h, 'write')
      spy.mockImplementationOnce(((b: Buffer, off: number, n: number, pos: number) => {
        injected = true
        return write(b, off, Math.min(1, n), pos)
      }) as typeof h.write)
      if (kind === 'zero')
        spy.mockImplementationOnce((async () => ({
          bytesWritten: 0,
          buffer: Buffer.alloc(0),
        })) as unknown as typeof h.write)
      if (kind === 'error') spy.mockRejectedValueOnce(new Error('disk full'))
    }
    return h
  })
  try {
    if (kind === 'short') await repairJsonlTail(file)
    else await expect(repairJsonlTail(file)).rejects.toThrow()
    expect(injected).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(kind === 'short' ? head + user('u', 'p1') : original)
  } finally {
    vi.restoreAllMocks()
  }
})

it('preserves a valid final native row without LF', async () => {
  const file = path.join(home, 'native.jsonl')
  const first = user('first', null)
  fs.writeFileSync(file, first)
  await readJournalCursor(file)
  const last = user('last', 'first').trimEnd()
  fs.appendFileSync(file, last)
  const state = await readJournalCursor(file)
  expect(state.parent).toBe('last')
  expect(state.uuids).toEqual(['first', 'last'])
  expect(fs.readFileSync(file, 'utf8')).toBe(first + last + '\n')
})
