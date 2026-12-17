import 'reflect-metadata'
import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { followCompactLinks, recordCompactLink } from './session-core'
import { flushCompactLinks } from './compact-links'
import { runtimeCounterValues } from '../utils/runtime-counters'

it('does not perform synchronous file IO for compact transitions or chain lookup', async () => {
  const read = vi.spyOn(fs, 'readFileSync')
  const write = vi.spyOn(fs, 'writeFileSync')
  try {
    for (let index = 0; index < 50; index++) recordCompactLink(`synthetic-${index}`, `synthetic-${index + 1}`)
    expect(followCompactLinks('synthetic-0')).toBe('synthetic-10')
    const compactCalls = [...read.mock.calls, ...write.mock.calls].filter(([file]) =>
      String(file).includes('compact-links.json'),
    )
    expect(compactCalls).toHaveLength(0)
    await flushCompactLinks()
    expect(runtimeCounterValues()).toMatchObject({
      compactLinkEntries: 50,
      compactLinkReadsPending: 0,
      compactLinkWritesPending: 0,
    })
  } finally {
    await flushCompactLinks()
    read.mockRestore()
    write.mockRestore()
  }
})
