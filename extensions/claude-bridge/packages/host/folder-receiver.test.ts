import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { folderReceiver } from './folder-receiver'
import { FOLDER_CHUNK_BYTES } from '@kamin/bridge-contracts/folder-transfer'

let root: string
let receive: ReturnType<typeof folderReceiver>
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-folder-check-'))
  receive = folderReceiver(root)
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

it('reuses the root and the last created directory across batches', async () => {
  const id = await receive({ op: 'begin', name: 'root' })
  const mkdir = vi.spyOn(fs, 'mkdir')
  try {
    await receive({ op: 'write', id, items: [{ path: ['a'], data: '' }, { path: ['sub'] }] })
    await receive({ op: 'write', id, items: [{ path: ['sub', 'b'], data: '' }, { path: ['sub', 'c'], data: '' }] })
    expect(mkdir).toHaveBeenCalledTimes(1)
  } finally { mkdir.mockRestore() }
  const dir = await receive({ op: 'finish', id })
  expect((await fs.readdir(path.join(dir, 'sub'))).sort()).toEqual(['b', 'c'])
})

it('publishes one folder with nested names, empty files and empty directories', async () => {
  const id = await receive({ op: 'begin', name: 'Проект 1' })
  await receive({ op: 'write', id, items: [
    { path: ['empty'] }, { path: ['file'], data: '' }, { path: ['sub', 'file'], data: 'YQ==' },
  ] })
  await receive({ op: 'write', id, items: [{ path: ['sub', 'file'], data: 'Yg==', offset: 1 }] })
  const folder = await receive({ op: 'finish', id })
  expect(path.basename(folder)).toBe('Проект 1')
  expect(await fs.readFile(path.join(folder, 'sub', 'file'), 'utf8')).toBe('ab')
  expect(await fs.readFile(path.join(folder, 'file'), 'utf8')).toBe('')
  expect(await fs.readdir(path.join(folder, 'empty'))).toEqual([])
  await expect(receive({ op: 'abort', id })).rejects.toThrow('expired')
})

it.each(['..', '.', 'a/b', 'a\\b', '', '\0', '../escape'])('rejects an unsafe segment %j and discards partial content', async name => {
  await expect(receive({ op: 'begin', name })).rejects.toThrow()
  const id = await receive({ op: 'begin', name: 'safe' })
  await expect(receive({ op: 'write', id, items: [{ path: ['file'], data: '' }, { path: [name] }] })).rejects.toThrow()
  expect(await fs.readdir(path.join(root, 'chat-folders'))).toEqual([])
})

it('stops at its limits and keeps nothing of what was over them', async () => {
  const limited = folderReceiver(root, { limits: { maxFiles: 2, maxBytes: 3 } })
  const write = async (...items: Array<{ path: string[]; data: string }>) => limited({ op: 'write', id: await limited({ op: 'begin', name: 'root' }), items })
  await expect(write({ path: ['a'], data: 'YQ==' }, { path: ['b'], data: 'YQ==' }, { path: ['c'], data: '' })).rejects.toThrow('more than 2 files')
  await expect(write({ path: ['a'], data: 'YWFhYQ==' })).rejects.toThrow('larger than')
  expect(await fs.readdir(path.join(root, 'chat-folders'))).toEqual([])
})

it('cancels only the requested transfer and rejects invalid chunks', async () => {
  const begin = () => receive({ op: 'begin', name: 'same' })
  const first = await begin(), second = await begin()
  await receive({ op: 'abort', id: first })
  await expect(receive({ op: 'finish', id: first })).rejects.toThrow('expired')
  await expect(receive({ op: 'finish', id: second })).resolves.toBeTruthy()
  for (const item of [{ data: '!' }, { data: '', offset: 1 }, { data: Buffer.alloc(FOLDER_CHUNK_BYTES + 1).toString('base64') }]) {
    const id = await begin()
    await expect(receive({ op: 'write', id, items: [{ path: ['bad'], ...item }] })).rejects.toThrow()
  }
  expect(await fs.readdir(path.join(root, 'chat-folders'))).toHaveLength(1)
})
