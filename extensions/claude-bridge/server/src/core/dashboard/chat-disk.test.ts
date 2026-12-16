import { testDirectory } from '../../../test-support/test-directory.mts'
import { expect, it, onTestFinished } from 'vitest'
import { mkdir, writeFile, link, rm, symlink, lstat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chatDiskSampler, measureChatDisk } from './chat-disk'
import { computeProjectSlug } from '../conversation/native-paths'
import { chatDiskItem, storageItems } from '../../ui/src/components/dashboard/chat-disk'

it('counts session trees and engine stores without reading or multiplying linked files', async () => {
  const root = await testDirectory(path.join(os.tmpdir(), 'chat-disk-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const claude = path.join(root, 'claude')
  const codex = path.join(root, 'codex')
  const antigravity = path.join(root, 'agy')
  const scan = () => measureChatDisk({ claude, codex, antigravity })
  const session = (id: string) => path.join(claude, 'bridge-sessions', 'owner', id)
  const project = (id: string) => path.join(claude, 'projects', computeProjectSlug(session(id)))
  for (const [id, marker] of [
    ['a', '.mcp.json'],
    ['b', 'codex-choice-1.json'],
    ['c', '.bridge-agy-settings.json'],
    ['mixed', 'conversation.json'],
  ] as const) {
    await mkdir(session(id), { recursive: true })
    await writeFile(path.join(session(id), marker), '')
    await mkdir(project(id), { recursive: true })
  }
  const data = Buffer.alloc(65536, 1)
  const sessions = path.join(codex, 'sessions')
  const brain = path.join(antigravity, 'brain')
  await mkdir(sessions, { recursive: true })
  await mkdir(brain, { recursive: true })
  await writeFile(path.join(root, 'unrelated'), data)
  if (process.platform !== 'win32') await symlink(root, path.join(brain, 'loop'))
  const before = await scan()
  const file = path.join(project('a'), 'file.jsonl')
  await writeFile(file, data)
  const allocated = process.platform === 'win32' ? data.length : (await lstat(file)).blocks * 512
  await link(file, path.join(project('a'), 'copy.jsonl'))
  const single = await scan()
  expect(single.byEngine.claude - before.byEngine.claude).toBe(allocated)
  await link(file, path.join(sessions, 'link'))
  await link(file, path.join(brain, 'also-linked'))
  await writeFile(path.join(project('b'), 'thread'), data)
  await writeFile(path.join(project('c'), 'chat'), data)
  await writeFile(path.join(project('mixed'), 'unified'), data)
  await writeFile(path.join(brain, 'media'), data)
  const after = await scan()
  expect(after.partial).toBe(false)
  expect(after.byEngine.claude).toBe(before.byEngine.claude)
  expect(after.byEngine.codex - before.byEngine.codex).toBe(allocated)
  expect(after.byEngine.antigravity - before.byEngine.antigravity).toBe(2 * allocated)
  expect(after.sharedBytes - before.sharedBytes).toBe(2 * allocated)
  expect(after.totalBytes - before.totalBytes).toBe(5 * allocated)
  expect(storageItems(after).map((row) => row.label)).toEqual(['Chats', 'Shared', 'Disk free'])
  expect(chatDiskItem(after, 'unregistered').value).toBe('—')
  expect(storageItems({ ...after, partial: true })[1]?.value).toMatch(/^≥ /)
  expect(storageItems({ ...after, estimated: true })[1]?.value).toMatch(/^≈ /)
})

it('returns immediately, shares a single scan and retains the previous sample during refresh', async () => {
  const sample = {
    byEngine: { claude: 0, codex: 1024, antigravity: 0 },
    sharedBytes: 0,
    totalBytes: 1024,
    estimated: false,
    partial: false,
    volume: null,
    measuredAt: new Date().toISOString(),
  }
  let now = 0,
    calls = 0
  const read = chatDiskSampler(
    async () => {
      calls++
      return sample
    },
    () => now,
  )
  expect(chatDiskItem(read()).value).toBe('Measuring…')
  expect(read()).toBeNull()
  await new Promise((resolve) => setImmediate(resolve))
  expect(chatDiskItem(read(), 'codex').value).toBe('1 KiB')
  expect(chatDiskItem(read(), 'claude').value).toBe('0 B')
  expect(calls).toBe(1)
  now = 300001
  expect(read()).toBe(sample)
  expect(calls).toBe(2)
})
