import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfigStore } from './store'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-connection-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

const first = { serverUrl: 'ws://one.invalid', token: 'synthetic-one' }
const second = { serverUrl: 'ws://two.invalid', token: 'synthetic-two' }

it('tells about a new connection once it is on the disk', () => {
  const store = new ConfigStore(root)
  store.set(first)
  const seen: unknown[] = []
  const stop = store.onDidChange((config, previous) => seen.push([config, previous, new ConfigStore(root).get()]))
  store.set(second)
  stop()
  store.set(first)
  expect(seen).toEqual([[second, first, second]])
})

it('knows a first use from a later start with a connection or with chats', () => {
  const store = new ConfigStore(root)
  store.useStarted(first)
  expect(store.firstUse).toBe(true) // it stays so while this program runs
  expect(new ConfigStore(root).firstUse).toBe(false)
  const file = path.join(root, 'open-claude-bridge-config.json')
  fs.writeFileSync(file, JSON.stringify({ savedSessionsByToken: { a: [] } }))
  expect(new ConfigStore(root, false).firstUse).toBe(true)
  fs.writeFileSync(file, JSON.stringify({ savedSessionsByToken: { a: [{ conversationId: 'c' }] } }))
  expect(new ConfigStore(root, false).firstUse).toBe(false)
})

it('refuses a connection that could not be saved and goes on with the old one', () => {
  const store = new ConfigStore(root)
  store.set(first)
  const changed = vi.fn()
  store.onDidChange(changed)
  vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full') })
  expect(() => store.set(second)).toThrow('disk full')
  expect(store.get()).toEqual(first)
  expect(changed).not.toHaveBeenCalled()
  vi.restoreAllMocks()
  expect(new ConfigStore(root).get()).toEqual(first)
})
