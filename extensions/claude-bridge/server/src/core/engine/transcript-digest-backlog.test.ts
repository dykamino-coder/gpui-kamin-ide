import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { digestOf, forgetDigest, noteAppended, resetDigestsForTests } from './transcript-digest'

it('coalesces waiting appends, allows a follow-up during a read and drops a forgotten log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-queue-'))
  const file = (name: string) => path.join(dir, name)
  const gate = Promise.withResolvers<void>()
  const opened: string[] = []
  const open = fsp.open
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(file(name), '')
  vi.useFakeTimers()
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (name, flags, mode) => {
    if (typeof name !== 'string' || !name.startsWith(dir + path.sep)) return open(name, flags, mode)
    opened.push(path.basename(name))
    await gate.promise
    return open(name, flags, mode)
  })
  try {
    noteAppended(file('a'))
    noteAppended(file('b'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(opened).toEqual(['a', 'b'])
    for (let i = 0; i < 4; i++) {
      for (const name of ['c', 'd', 'a']) noteAppended(file(name))
      await vi.advanceTimersByTimeAsync(1000)
    }
    forgetDigest(file('d'))
    gate.resolve()
    vi.useRealTimers()
    await vi.waitFor(() => expect(opened).toEqual(['a', 'b', 'c', 'a']))
  } finally {
    gate.resolve()
    vi.useRealTimers()
    spy.mockRestore()
    await Promise.all(['a', 'b', 'c'].map((name) => digestOf(file(name))))
    resetDigestsForTests()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
