import assert from 'node:assert/strict'
import { mkdir, readFile, rename, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { MAX_FILE_BYTES } from '../src/file-operations.js'
import { fileFixture } from './file-fixture.js'

async function externalAtomicReplace(source: string, destination: string) {
  // Windows can temporarily reject replacing a watched/read target. Retry only
  // the external editor fixture action; persistent/other failures still fail.
  const deadline = Date.now() + 500
  for (;;) {
    try { await rename(source, destination); return }
    catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM'
        || Date.now() >= deadline) throw error
      await sleep(25)
    }
  }
}

const nativeWatches = (files: unknown) => (files as { fileViews: { watches: { size: number } } }).fileViews.watches.size

test('reconnecting after a folder disappears restores other watches without leaking a socket', async t => {
  const f = await fileFixture(t)
  const first = f.client()
  const folder = join(f.root, 'old')
  const keep = join(f.root, 'keep.txt')
  await mkdir(folder)
  await writeFile(keep, 'kept')
  await first.send('file-viewer:watch', keep)
  await first.send('file-viewer:watch', join(folder, 'gone'))
  await first.send('file-tree:watch', folder)
  await first.send('workspace:sync')
  const id = (first.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0].id
  first.attachment.dispose()
  await rename(folder, join(f.root, 'moved'))
  const next = f.client()
  await next.send('workspace:sync', { fileViewId: id })
  const state = (next.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0]
  assert.equal(state.id, id)
  assert.deepEqual(state.files, [keep])
  assert.deepEqual(state.trees, [])
  assert.equal(f.errors.length, 2)
  assert.ok(next.frames.some(frame => frame.channel === 'file-viewer:external-change'
    && (frame.args as any[])[0].content === 'kept'))
  next.attachment.dispose()
  assert.equal(nativeWatches(f.files), 0)
})

test('a detached snapshot stops before reading the next subscribed file', async t => {
  const f = await fileFixture(t)
  const first = f.client()
  const large = join(f.root, 'large')
  await writeFile(join(f.root, 'one'), 'one')
  await writeFile(large, '')
  await truncate(large, MAX_FILE_BYTES + 1)
  await first.send('file-viewer:watch', 'one')
  await first.send('file-viewer:watch', large)
  first.attachment.dispose()
  const next = f.files.attach({ async postMessage(frame) {
    if (frame.channel === 'file-viewer:external-change') next.dispose()
    return true
  } })
  await next.receive({ kind: 'send', channel: 'workspace:sync', args: [] })
  assert.equal(nativeWatches(f.files), 0)
  assert.deepEqual(f.errors, [])
})

test('a file view with zero sockets keeps its subscriptions but reads nothing; re-attach refreshes snapshots without replaying mutations', async t => {
  const f = await fileFixture(t)
  const first = f.client()
  const path = join(f.root, 'draft.txt')
  await first.invoke('file-viewer:write', path, 'user write once')
  await first.invoke('file-tree:rename', path, join(f.root, 'renamed.txt'))
  const renamed = join(f.root, 'renamed.txt')
  await first.send('file-viewer:watch', renamed)
  await first.send('file-tree:watch', f.root)
  await first.send('workspace:sync')
  const state = (first.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0]
  assert.deepEqual(state.files, [renamed])
  assert.deepEqual(state.trees, [f.root])
  assert.equal(nativeWatches(f.files), 2)
  first.attachment.dispose()
  const detachedCount = first.frames.length
  // Nobody looks: the native watches are closed and a change reads nothing
  // (an oversized file would report a read error if it were read).
  assert.equal(nativeWatches(f.files), 0)
  await truncate(renamed, MAX_FILE_BYTES + 1)
  await sleep(300)
  assert.deepEqual(f.errors, [])
  await writeFile(renamed, 'agent changed while offline')
  await mkdir(join(f.root, 'created-offline'))
  const reopened = f.client()
  // Child FilePanel effects can install a watch before the parent's sync
  // effect. The opaque identity must bind that first frame to retained state.
  await reopened.attachment.receive({ kind: 'send', channel: 'file-viewer:watch', args: [renamed], fileViewId: state.id })
  await reopened.send('workspace:sync', { fileViewId: state.id })
  const frames = reopened.frames
  assert.equal((frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0].id, state.id)
  assert.ok(frames.some(frame => frame.channel === 'file-viewer:external-change'
    && (frame.args as any[])[0].content === 'agent changed while offline'))
  assert.ok(frames.some(frame => frame.channel === 'file-tree:change' && (frame.args as any[])[0].resync))
  assert.ok((await reopened.invoke('file-tree:list-dir', f.root)).some((entry: any) => entry.name === 'created-offline'))
  assert.equal(await readFile(renamed, 'utf8'), 'agent changed while offline')
  assert.equal((await reopened.reply('file-viewer:read', path)).ok, false)
  // Only explicit initial invokes mutated disk; sync delegates just a read
  // snapshot request to the shared host, never a recorded write or rename.
  assert.deepEqual(f.forwarded.map(frame => 'channel' in frame && frame.channel), ['workspace:sync', 'workspace:sync'])
  const nextFile = reopened.next('file-viewer:external-change', value => value.content === 'after reopen')
  const nextTree = reopened.next('file-tree:change', value => value.changedPath === join(f.root, 'later.txt'))
  await writeFile(join(f.root, 'atomic'), 'after reopen')
  await externalAtomicReplace(join(f.root, 'atomic'), renamed)
  await writeFile(join(f.root, 'later.txt'), 'later')
  await Promise.all([nextFile, nextTree])
  assert.equal(first.frames.length, detachedCount)
  reopened.attachment.dispose()
  // Closing and opening a new tab, without sessionStorage, adopts host state.
  const fresh = f.client()
  await fresh.send('workspace:sync')
  assert.equal((fresh.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0].id, state.id)
})

test('Windows reports the disk spelling even if the subscription used different case', {
  skip: process.platform !== 'win32',
}, async t => {
  const f = await fileFixture(t), client = f.client()
  const file = join(f.root, 'Mixed.txt'), alias = join(f.root, 'mixed.txt')
  await writeFile(file, 'initial')
  try { await readFile(alias) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('case-sensitive folder')
    throw error
  }
  await client.send('file-viewer:watch', alias)
  await client.send('workspace:sync')
  const changed = client.next('file-viewer:external-change', value => value.path === alias && value.content === 'updated')
  await writeFile(file, 'updated')
  await changed
})

test('two pages get independent host file views even when a new tab copied sessionStorage', async t => {
  const f = await fileFixture(t)
  const path = join(f.root, 'shared.txt')
  await writeFile(path, 'initial')
  const first = f.client()
  await first.send('file-viewer:watch', path)
  await first.send('workspace:sync')
  const id = (first.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0].id
  const second = f.client()
  await second.send('workspace:sync', { fileViewId: id })
  const state = (second.frames.find(frame => frame.channel === 'workspace:files-state')!.args as any[])[0]
  assert.notEqual(state.id, id)
  assert.deepEqual(state.files, [path])
  // Both pages watch the file through one native watch of its folder.
  assert.equal(nativeWatches(f.files), 1)
  await second.send('file-viewer:unwatch', path)
  assert.equal(nativeWatches(f.files), 1)
  const secondCount = second.frames.length
  const changed = first.next('file-viewer:external-change', value => value.content === 'still watching')
  await writeFile(path, 'still watching')
  await changed
  assert.equal(second.frames.length, secondCount)
  assert.deepEqual(f.errors, [])
})

test('the last page leaving closes the shared native watch, and a returning page installs it again', async t => {
  const f = await fileFixture(t)
  const path = join(f.root, 'shared.txt')
  await writeFile(path, 'initial')
  const first = f.client()
  await first.send('file-viewer:watch', path)
  await first.send('workspace:sync')
  const second = f.client()
  await second.send('file-viewer:watch', path)
  await second.send('workspace:sync')
  assert.equal(nativeWatches(f.files), 1)
  first.attachment.dispose()
  assert.equal(nativeWatches(f.files), 1)
  second.attachment.dispose()
  assert.equal(nativeWatches(f.files), 0)
  const third = f.client()
  await third.send('workspace:sync')
  assert.equal(nativeWatches(f.files), 1)
  const changed = third.next('file-viewer:external-change', value => value.content === 'back')
  await writeFile(path, 'back')
  await changed
  assert.deepEqual(f.errors, [])
})