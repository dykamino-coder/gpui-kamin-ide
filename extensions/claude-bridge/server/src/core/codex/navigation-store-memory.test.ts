import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture } from './navigation.fixture'
import { installNavigationFiles } from './navigation-files.fixture'

beforeEach(installNavigationFiles)
afterEach(() => vi.restoreAllMocks())

describe('navigation journal publication', () => {
  it('writes originals incrementally instead of rewriting all earlier prompt bodies', () => {
    const f = fixture(0)
    const write = vi.spyOn(fs, 'writeFileSync')
    for (let index = 0; index < 40; index++) {
      f.store.remember(`source-${index}`, { text: 'x'.repeat(10000), attachments: [] })
      f.store.accepted(`source-${index}`, `turn-${index}`)
    }
    const bytes = write.mock.calls.reduce((sum, [, data]) => sum + Buffer.byteLength(String(data)), 0)
    expect(bytes).toBeLessThan(1000000)
    expect(Object.keys(f.open().store.state.sources)).toHaveLength(40)
    expect(f.open().store.source('turn-0')?.[1].draft.text).toHaveLength(10000)
  })

  it.each(['record', 'pointer'])('keeps the last published state when the %s rename fails', (publication) => {
    const f = fixture(1)
    const before = structuredClone(f.store.state)
    const rename = vi.mocked(fs.renameSync).getMockImplementation()!
    const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if ((String(to) === f.store.file) === (publication === 'pointer')) throw new Error('disk full')
      rename(from, to)
    })
    expect(() =>
      f.store.update((state) => {
        state.sources = {}
      }),
    ).toThrow('disk full')
    expect(f.store.state).toEqual(before)
    expect(f.open().store.state).toEqual(before)
    failure.mockImplementation(rename)
    f.store.update((state) => {
      state.sources = {}
    })
    expect(f.open().store.state.sources).toEqual({})
  })
})
