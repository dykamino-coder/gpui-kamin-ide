import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { flushStateWrites } from '../../state-writer'

// What a page calls, over a disk of its own.

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))

export const config = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
export const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
export let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-drafts-'))
  handlers.clear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await flushStateWrites()
  fs.rmSync(dir, { recursive: true, force: true })
})
