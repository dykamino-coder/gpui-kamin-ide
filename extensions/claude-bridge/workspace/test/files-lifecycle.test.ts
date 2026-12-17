import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { WorkspaceFiles } from '../src/files.js'
import { fileFixture } from './file-fixture.js'

test('symlink paths preserve the container filesystem semantics', async t => {
  const f = await fileFixture(t)
  const client = f.client()
  const directory = join(f.root, 'target')
  await mkdir(directory)
  const target = join(directory, 'target.txt')
  const link = join(f.root, 'link')
  let selected = link
  await writeFile(target, 'target')
  try { await symlink(target, link, 'file') }
  catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      // Junctions exercise native path redirection without SeCreateSymbolicLinkPrivilege.
      await symlink(directory, link, 'junction')
      selected = join(link, 'target.txt')
    } else {
      throw error
    }
  }
  try {
    assert.equal((await client.invoke('file-viewer:read', selected)).content, 'target')
    await client.invoke('file-viewer:write', selected, 'through link')
    assert.equal(await readFile(target, 'utf8'), 'through link')
    assert.equal((await lstat(link)).isSymbolicLink(), true)
  } finally {
    // Avoid concurrent removal of the Windows alias and its target: CI reported
    // ENOTEMPTY from the fixture's recursive cleanup after both assertions passed.
    await unlink(link)
  }
})

test('FIFO selections fail promptly without truncation or a blocked read', { skip: process.platform === 'win32' }, async t => {
  const f = await fileFixture(t)
  const client = f.client()
  const fifo = join(f.root, 'owned-fifo')
  await promisify(execFile)('mkfifo', [fifo], { timeout: 3000 })
  assert.match(String((await client.reply('file-viewer:read', fifo)).error), /regular file/)
  assert.equal((await client.reply('file-viewer:write', fifo, 'text')).ok, false)
})

test('a backend disposal failure still releases every other view', async t => {
  const f = await fileFixture(t)
  let disposed = 0
  const files = new WorkspaceFiles({ attach() {
    return { async receive() { throw new Error('Unused') }, dispose() { disposed++; throw new Error('Fixture dispose failure') } }
  } }, { root: f.root, onWatchError(error) { assert.fail(error.message) } })
  for (let i = 0; i < 2; i++) {
    const view = files.attach({ async postMessage() { assert.fail('Disposed view emitted'); return false } })
    await view.receive({ kind: 'send', channel: 'file-viewer:watch', args: [join(f.root, `pending-${i}`)] })
  }
  assert.throws(() => files.dispose(), error => error instanceof AggregateError && error.errors.length === 2)
  assert.equal(disposed, 2)
  files.dispose()
})
