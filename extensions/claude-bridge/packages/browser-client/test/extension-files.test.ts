import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FolderRequest } from '@kamin/bridge-contracts/folder-transfer'
import { FOLDER_CHUNK_BYTES } from '@kamin/bridge-contracts/folder-transfer'
import { sendExtension } from '../src/extension-files'
import { zipFiles } from '../src/zip'
import { zipFile } from '../../test-support/zip-file.mjs'

const zip = (files: Parameters<typeof zipFile>[0]) => new Blob([new Uint8Array(zipFile(files))])

/** A host that puts the files together. */
function host() {
  const files = new Map<string, string>(), requests: FolderRequest[] = []
  const send = async (request: FolderRequest) => {
    requests.push(request)
    if (request.op === 'write') for (const { path, data } of request.items) {
      const name = path.join('/')
      files.set(name, (files.get(name) ?? '') + Buffer.from(data!, 'base64').toString())
    }
    return 'folder-1'
  }
  return { files, requests, send }
}
const names = (requests: FolderRequest[]) => requests.map(({ op }) => op)

test('a zip arrives as its files, without what systems add', async () => {
  const { files, requests, send } = host()
  const archive = zip({ 'tidy/': '', 'tidy/SKILL.md': 'Clean', 'tidy/a\\b.txt': ['stored', { stored: true }], '__MACOSX/tidy/._SKILL.md': 'x', 'tidy/node_modules/x/i.js': 'x', 'tidy/link': ['/etc/passwd', { mode: 0o120777 }] })
  const seen: number[] = []
  assert.equal(await sendExtension({ zip: new File([archive], 'tidy-main.zip') }, send, ({ done, total }) => seen.push(done / total)), 'folder-1')
  assert.deepEqual([...files], [['tidy/SKILL.md', 'Clean'], ['tidy/a/b.txt', 'stored'], ['tidy/node_modules/x/i.js', 'x']])
  assert.deepEqual(requests[0], { op: 'begin', name: 'tidy-main' })
  assert.equal(seen.at(-1), 1)
})

test('a path loses its empty and dot parts, and one that leads out goes to the host as it is', async () => {
  const { files, send } = host()
  await sendExtension({ zip: zip({ './skills/x/SKILL.md': 'Do', 'a//b/./c.txt': 'c', '../out.txt': 'o' }) }, send)
  assert.deepEqual([...files.keys()], ['skills/x/SKILL.md', 'a/b/c.txt', '../out.txt'])
})

test('a picked folder keeps its name, and a large file goes in parts', async () => {
  const { files, requests, send } = host()
  const large = 'x'.repeat(FOLDER_CHUNK_BYTES + 5)
  const picked = Object.assign(new File([large], 'big.txt'), {})
  Object.defineProperty(picked, 'webkitRelativePath', { value: 'lint/docs/big.txt' })
  await sendExtension({ files: [picked] }, send)
  assert.deepEqual(requests[0], { op: 'begin', name: 'lint' })
  assert.deepEqual(names(requests), ['begin', 'write', 'write'])
  assert.equal(files.get('docs/big.txt'), large)
})

test('files of a program need no File, also empty ones', async () => {
  const { files, requests, send } = host()
  await sendExtension({ name: 'mine', files: [{ path: 'SKILL.md', data: 'Do' }, { path: 'empty', data: new Uint8Array() }] }, send)
  assert.deepEqual([[...files], requests[0]], [[['SKILL.md', 'Do'], ['empty', '']], { op: 'begin', name: 'mine' }])
  // A generator gives its files only once.
  const once = host()
  await sendExtension({ files: (function* () { yield { path: 'SKILL.md', data: 'Once' } })() }, once.send)
  assert.deepEqual([...once.files], [['SKILL.md', 'Once']])
  await assert.rejects(sendExtension({ files: [{ path: '.git/config', data: 'x' }] }, send), /no files to install/)
})

test('a broken archive says so and leaves nothing on the host', async () => {
  const whole = zip({ 'SKILL.md': 'Clean the folder', 'more.txt': 'more' })
  await assert.rejects(zipFiles(new Blob(['not a zip'])), /not a zip file or it is cut off/)
  await assert.rejects(zipFiles(whole.slice(0, whole.size - 30)), /cut off/)
  await assert.rejects(zipFiles(zip({ a: ['secret', { flags: 1 }] })), /password/)
  for (const [how, why] of [[{ size: 3 }, /larger than it says/], [{ size: 40 }, /cut off/], [{ crc: 1 }, /damaged/]] as const) {
    const { requests, send } = host()
    await assert.rejects(sendExtension({ zip: zip({ 'first.txt': 'ok', 'SKILL.md': ['Clean the folder', how] }) }, send), why)
    assert.equal(requests.at(-1)!.op, 'abort')
  }
  // More than the limit is refused by what the list says, before anything is unpacked.
  const { requests, send } = host()
  await assert.rejects(sendExtension({ zip: zip({ bomb: ['x', { size: 200 * 1024 * 1024 }] }) }, send), /larger than 128 MB/)
  assert.deepEqual(requests, [])
})
