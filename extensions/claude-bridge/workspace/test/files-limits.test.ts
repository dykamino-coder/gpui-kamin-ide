import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileText, MAX_FILE_BYTES, readContainerFile } from '../src/file-operations.js'
import { fileFixture } from './file-fixture.js'

test('encoded viewer limit counts escaped controls, non-ASCII and invalid UTF-8 exactly', () => {
  const limit = 12 * 1024 * 1024
  const prefix = Buffer.concat([Buffer.from(Array.from({ length: 32 }, (_, i) => i)),
    Buffer.from('漢字"\\🙂'), Buffer.from([255, 192, 128])])
  const free = limit - Buffer.byteLength(JSON.stringify(prefix.toString('utf8')))
  const exact = Buffer.concat([prefix, Buffer.alloc(Math.floor(free / 6)), Buffer.alloc(free % 6, 97)])
  assert.equal(fileText(exact), exact.toString('utf8'))
  assert.throws(() => fileText(Buffer.concat([exact, Buffer.from('a')])), /encoded frame limit/)
  assert.equal(fileText(Buffer.alloc(MAX_FILE_BYTES, 97)).length, MAX_FILE_BYTES)
})

test('exact-size reads preserve bytes including partial blocks, empty and full files', async t => {
  const f = await fileFixture(t)
  const path = join(f.root, 'bytes')
  for (const size of [0, 1, 65535, 65536, 65537, MAX_FILE_BYTES]) {
    const data = Buffer.alloc(size, 'file content')
    await writeFile(path, data)
    const result = await readContainerFile(path)
    assert.equal(result.size, size)
    assert.deepEqual(result.bytes, data)
  }
})

test('listing keeps folders first and orders across several full and partial batches', async t => {
  const f = await fileFixture(t)
  const names = Array.from({ length: 97 }, (_, id) => 'file-' + (97 - id))
  for (const name of names) await writeFile(join(f.root, name), name)
  await mkdir(join(f.root, 'z-dir'))
  const rows = await f.client().invoke('file-tree:list-dir', '.')
  assert.deepEqual(rows.map((row: { name: string }) => row.name), ['z-dir', ...names.sort((a, b) => a.localeCompare(b))])
  for (const row of rows.slice(1)) assert.equal(row.size, row.name.length)
})
