import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { releaseBrowserStorage } from '../scripts/browser-storage.mjs'

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-storage-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const root = path.join(home, '.local', 'share', 'containers', 'storage')
  await fs.mkdir(root, { recursive: true })
  return { home, root: await fs.realpath(root) }
}

test('rootless browser image ownership is restored in its private namespace', async t => {
  const { home, root } = await fixture(t)
  const calls = []
  await releaseBrowserStorage(args => {
    calls.push(args)
    return { status: 0, stdout: args[0] === 'info' ? root : `1000 700 ${root}/layer` }
  }, home)
  assert.deepEqual(calls, [
    ['info', '--format', '{{.Store.GraphRoot}}'],
    ['unshare', 'find', root, '-xdev', '!', '-uid', '0', '-printf', '%U %m %p\n', '-quit'],
    ['unshare', 'chown', '-R', '0:0', '--', root],
    ['unshare', 'find', root, '-xdev', '-type', 'd', '!', '-perm', '-u=rwx', '-printf', '%m %p\n', '-quit'],
    ['unshare', 'chmod', '-R', 'u+rwX', '--', root],
  ])
  await assert.rejects(fs.access(root), { code: 'ENOENT' })
})

test('private image directories without owner-write permission are removed', { skip: process.platform !== 'linux' }, async t => {
  const { home, root } = await fixture(t)
  const layer = path.join(root, 'read-only-layer')
  await fs.mkdir(layer)
  await fs.writeFile(path.join(layer, 'image-file'), 'fixture')
  await fs.chmod(layer, 0o500)
  try {
    await releaseBrowserStorage(args => {
      if (args[0] === 'info') return { status: 0, stdout: root }
      // The fixture already belongs to this user; execute real find/chmod.
      if (args[1] === 'chown') return { status: 0 }
      return spawnSync(args[1], args.slice(2), { encoding: 'utf8' })
    }, home)
    await assert.rejects(fs.access(root), { code: 'ENOENT' })
  } finally {
    await fs.chmod(layer, 0o700).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
})

test('a shared graph root, the HOME itself and failed inspection never change ownership', async t => {
  const { home, root } = await fixture(t)
  for (const graph of [home, path.dirname(home)]) {
    const calls = []
    await assert.rejects(releaseBrowserStorage(args => {
      calls.push(args)
      return { status: 0, stdout: graph }
    }, home), /outside the isolated/)
    assert.equal(calls.length, 1)
  }
  const calls = []
  await assert.rejects(releaseBrowserStorage(args => {
    calls.push(args)
    return { status: args[0] === 'info' ? 0 : 1, stdout: root }
  }, home), /inspect private image ownership/)
  assert.equal(calls.length, 2)
})
