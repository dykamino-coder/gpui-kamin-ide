import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createCompactLinkStore } from './compact-links'

const directories: string[] = []
async function fixture(contents?: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-compact-links-test-'))
  directories.push(dir)
  const file = path.join(dir, 'compact-links.json')
  if (contents !== undefined) await fs.writeFile(file, contents)
  return { dir, file, store: createCompactLinkStore(file) }
}
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

it('preserves cold resume links while records made during loading win', async () => {
  const { file, store } = await fixture(JSON.stringify({ old: 'middle', middle: 'stale', untouched: 'tip' }))
  const loading = store.load()
  store.record('middle', 'latest')
  await loading
  await store.flush()
  expect(store.follow('old')).toBe('latest')
  const restarted = createCompactLinkStore(file)
  await restarted.load()
  expect(restarted.follow('old')).toBe('latest')
  expect(restarted.follow('untouched')).toBe('tip')
  expect(store.counts()).toEqual({ entries: 3, readsPending: 0, writesPending: 0 })
})

it('coalesces bursts behind one write and retains only the latest 500 links', async () => {
  const { dir, file, store } = await fixture()
  await store.load()
  const writeFile = fs.writeFile.bind(fs)
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const first = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
    await held
    return writeFile(...args)
  })
  store.record('first', 'tip')
  await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1))
  for (let index = 0; index < 2000; index++) store.record(`key-${index}`, `tip-${index}`)
  expect(store.counts()).toEqual({ entries: 500, readsPending: 0, writesPending: 1 })
  release()
  await store.flush()
  expect(first).toHaveBeenCalledTimes(2)
  expect(store.counts()).toEqual({ entries: 500, readsPending: 0, writesPending: 0 })
  expect(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')))).toHaveLength(500)
  expect(await fs.readdir(dir)).toEqual(['compact-links.json'])
  const restarted = createCompactLinkStore(file)
  await restarted.load()
  expect(restarted.follow('key-1499')).toBe('key-1499')
  expect(restarted.follow('key-1999')).toBe('tip-1999')
})

it('limits chain walks and keeps the newest record of two that point at each other', async () => {
  const { file, store } = await fixture()
  for (let index = 0; index < 20; index++) store.record(`chain-${index}`, `chain-${index + 1}`)
  store.record('a', 'b')
  store.record('b', 'a')
  await store.flush()
  expect(store.follow('chain-0')).toBe('chain-10')
  // Followed once or twice, from either end, the answer is one conversation.
  for (const id of ['a', 'b']) expect(store.follow(store.follow(id))).toBe('a')
  for (const id of ['a', 'b']) expect(store.follow(id)).toBe('a')
  await fs.writeFile(file, JSON.stringify({ a: 'b', b: 'a' }))
  const restarted = createCompactLinkStore(file)
  await restarted.load()
  for (const id of ['a', 'b']) expect(restarted.follow(id)).toBe('a')
})

it('drops links to Bridge side files and resolves an id taken from one to its chat', async () => {
  const side = 'chat.jsonl.bridge-switches'
  const { store } = await fixture(JSON.stringify({ chat: side, [side]: 'chat', older: 'chat' }))
  await store.load()
  store.record('chat', 'chat.jsonl.bridge-notices')
  expect(store.follow('chat')).toBe('chat')
  expect(store.follow('older')).toBe('chat')
  expect(store.follow(side)).toBe('chat')
  expect(store.counts().entries).toBe(1)
})

it.each(['{broken', '[]', ' '.repeat(1024 * 1024 + 1)])(
  'bounds invalid or oversized cold reads (%#)',
  async (contents) => {
    const { store, file, dir } = await fixture(contents)
    await store.load()
    expect(store.counts()).toEqual({ entries: 0, readsPending: 0, writesPending: 0 })
    store.record('valid', 'tip')
    await store.flush()
    expect(store.follow('valid')).toBe('tip')
    const saved = (await fs.readdir(dir)).filter((name) => name.includes('.damaged-'))
    expect(saved).toHaveLength(1)
    expect(await fs.readFile(path.join(dir, saved[0]!), 'utf8')).toBe(contents)
    const reopened = createCompactLinkStore(file)
    await reopened.load()
    expect(reopened.follow('valid')).toBe('tip')
  },
)

it('releases pending IO and temporary files on write failure, then accepts another record', async () => {
  const { dir, file, store } = await fixture()
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic rename failure'))
  store.record('old', 'middle')
  await store.flush()
  expect(store.counts()).toEqual({ entries: 1, readsPending: 0, writesPending: 0 })
  expect(await fs.readdir(dir)).toEqual([])
  store.record('middle', 'tip')
  await store.flush()
  expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ old: 'middle', middle: 'tip' })
})

it('retries a failed cold read before replacing the map', async () => {
  const { store, file } = await fixture('{"old":"tip"}')
  vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }))
  store.record('new', 'end')
  await store.flush()
  expect(await fs.readFile(file, 'utf8')).toBe('{"old":"tip"}')
  await store.load()
  expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ old: 'tip', new: 'end' })
})
