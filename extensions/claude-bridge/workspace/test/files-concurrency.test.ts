import assert from 'node:assert/strict'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileFixture } from './file-fixture.js'

test('two viewers read whole versions and commit in request order', async t => {
  const f = await fileFixture(t)
  const a = f.client(), b = f.client()
  const file = join(f.root, 'edit')
  const big = 'a'.repeat(2 * 1024 * 1024)
  const [, first, , last] = await Promise.all([
    a.invoke('file-viewer:write', file, big),
    b.reply('file-viewer:read', './edit'),
    b.invoke('file-viewer:write', 'edit', 'last'),
    a.reply('file-viewer:read', file),
  ])
  assert.equal((await readFile(file)).length, 4)
  assert.equal(first.ok, true, String(first.error))
  assert.ok((first.result as any).content === big)
  assert.equal(last.ok, true, String(last.error))
  assert.ok((last.result as any).content === 'last')
})

test('guarded save checks exact bytes, refuses a deleted file and releases its slot', async t => {
  const f = await fileFixture(t)
  const a = f.client(), b = f.client()
  const file = join(f.root, 'draft')
  await writeFile(file, 'old')
  const snapshot = await a.invoke('file-viewer:read', file)
  const commits = await Promise.all(['one', 'two'].map((value, i) =>
    (i ? b : a).reply('file-viewer:write', file, value, snapshot)))
  assert.deepEqual(commits.map(frame => frame.ok), [true, false])
  const now = await b.invoke('file-viewer:read', file)
  assert.equal(now.content, 'one')
  for (const stale of [{ ...now, content: 'two' }, null, {}, { ...now, size: 0 }]) {
    assert.equal((await a.reply('file-viewer:write', file, 'lost', stale)).ok, false)
  }
  assert.equal(await readFile(file, 'utf8'), 'one')
  await unlink(file)
  assert.equal((await a.reply('file-viewer:write', file, 'lost', now)).ok, false)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
})

test('rename waits for the source write and readers wait for the destination', async t => {
  const invalidated: string[] = []
  const f = await fileFixture(t, file => invalidated.push(file))
  const a = f.client(), b = f.client()
  const text = '🐈'.repeat(256 * 1024)
  const [, moved, read] = await Promise.all([
    a.invoke('file-viewer:write', 'a', text),
    b.invoke('file-tree:rename', './a', 'b'),
    a.invoke('file-viewer:read', 'b'),
  ])
  assert.equal(moved.size, Buffer.byteLength(text))
  assert.ok(read.content === text)
  assert.deepEqual(invalidated, ['a', 'a', 'b'].map(name => join(f.root, name)))
})
