// A separate HOME and process are essential: real shared handlers use singleton
// registries and ~/.claude. This fixture never loads the operator's profile.
// Gate just the primary membership replacement in the recovery fixture.
const disk = require('node:fs/promises')
const { existsSync, readFileSync } = require('node:fs')
const renameFile = disk.rename
async function rename(from, to) {
  await renameFile(from, to)
  if (to.endsWith('workspace-sessions.json') && process.connected) process.send('membership-written')
}
// The file also holds the list of chats, which is saved on its own: only a
// write that changes the messages is a step of the delivery.
const ledger = () => path.join(process.argv[2], 'storage', 'workspace-submissions-v2.json')
const messagesOnDisk = () => {
  const file = ledger()
  return existsSync(file) ? JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).submissions) : '[]'
}
process.on('message', message => {
  if (typeof message === 'object' && message.pauseAfter) {
    let remaining = message.count ?? 1
    let messages = messagesOnDisk()
    disk.rename = async (from, to) => {
      await rename(from, to)
      const matches = message.pauseAfter === 'draft'
        ? to.includes(path.sep + 'workspace-drafts' + path.sep) && to.endsWith('.json')
        : to === ledger() && messages !== (messages = messagesOnDisk())
      if (matches && --remaining === 0) {
        process.send('saved')
        await new Promise(() => {})
      }
    }
    process.send('armed')
    return
  }
  // The next write of messages takes until the test lets it go.
  if (message === 'hold-ledger') {
    let messages = messagesOnDisk()
    disk.rename = async (from, to) => {
      await rename(from, to)
      if (to !== ledger() || messages === (messages = messagesOnDisk())) return
      disk.rename = rename
      const release = require('node:events').once(process, 'message')
      process.send('ledger-held')
      await release
    }
    process.send('ledger-armed')
    return
  }
  if (message === 'fail-membership') {
    disk.rename = async (from, to) => {
      if (to.endsWith('workspace-sessions.json')) throw new Error('disk full')
      return rename(from, to)
    }
    process.send('membership-blocked')
    return
  }
  if (message === 'allow-membership') {
    disk.rename = rename
    process.send('membership-allowed')
    return
  }
  if (message !== 'hold-membership') return
  disk.rename = async (from, to) => {
    if (to.endsWith('workspace-sessions.json')) {
      disk.rename = rename
      const release = require('node:events').once(process, 'message')
      process.send('membership-held')
      await release
    }
    return rename(from, to)
  }
  process.send('membership-armed')
})
const path = require('node:path')
// Delay real directory reads in this isolated child only. The tool, reporter,
// socket and HTTP heartbeat all run on their production clocks.
if (process.argv[4] === 'slow-search') {
  const fs = require('node:fs')
  // The fallback test already isolates PATH. A packaged Node executable
  // can still have adjacent binaries that would skip the delayed JS walk.
  process.env.KAMIN_SEARCH = '0'
  const exists = fs.existsSync
  const host = path.dirname(process.execPath)
  const rg = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const bundled = new Set([path.join(host, rg), path.join(host, '..', rg)])
  fs.existsSync = file => !bundled.has(file) && exists(file)
  const readdir = fs.readdir
  const prefix = path.join(process.argv[2], 'slow-search') + path.sep
  fs.readdir = function (dir, ...args) {
    if (typeof dir === 'string' && path.normalize(dir).startsWith(prefix)) {
      setTimeout(() => readdir(dir, ...args), 11_000)
    } else readdir(dir, ...args)
  }
}
const { createSharedBackend } = require('../../dist/runtime.cjs')

async function main() {
  const { startWorkspaceServer, WorkspaceAuth, serverTokenResolver, createBrowserEnvironment, WorkspacePreview } = await import('../../dist/index.js')
  const [root, upstream, mode, network] = process.argv.slice(2)
  if (network === 'offline') require('./offline-fetch.cjs')(root)
  const preview = mode === 'browser' ? new WorkspacePreview() : undefined
  const browser = preview ? createBrowserEnvironment({ root, preview }) : undefined
  let clipboard = ''
  const backend = createSharedBackend({
    root, storage: path.join(root, 'storage'), serverUrl: upstream, token: 'synthetic-workspace-token', version: 'fixture',
    environment: browser?.environment ?? {
      clipboard: { readText: async () => clipboard, writeText: async text => { clipboard = text } },
      message: async (level, text) => {
        if (level === 'warning' && text.includes('Open chats')) process.send('storage-warning')
      },
      pickPaths: async () => { throw new Error('No browser path chooser in this fixture') },
      savePath: async () => { throw new Error('No browser save dialog in this fixture') },
      openExternal: async () => { throw new Error('No browser navigation in this fixture') },
      openDocument: async () => { throw new Error('No browser editor in this fixture') },
      reveal: async () => { throw new Error('No browser file panel in this fixture') },
    },
  })
  const recheck = mode === 'recheck'
  const resolve = recheck ? serverTokenResolver(upstream) : async () => ({ id: 'fixture' })
  const auth = new WorkspaceAuth('synthetic-workspace-token', resolve)
  const server = await startWorkspaceServer({ backend: browser ? browser.wrap(backend) : backend, auth, preview, port: 0,
    ...(recheck ? { revalidateMs: 100 } : {}) })
  process.on('message', async message => {
    if (message === 'shutdown') {
      await server.close()
      const tmp = require('node:os').tmpdir()
      const fs = require('node:fs')
      const scripts = path.join(tmp, 'kamin-bridge-scripts' + (process.platform === 'win32' ? '' : '-' + process.getuid()))
      const snapshots = fs.existsSync(scripts) ? fs.readdirSync(scripts).filter(name => name.startsWith('snapshot-')) : []
      backend.dispose()
      backend.dispose() // idempotence
      // An embedding process can stay alive. Its exit hook cannot do this cleanup for it.
      await new Promise(resolve => setImmediate(resolve))
      if (snapshots.some(name => fs.existsSync(path.join(scripts, name)))) process.exitCode = 1
      process.send({ closed: true })
      process.disconnect()
      // No process.exit: the parent asserts natural exit, exposing leaked timers.
    }
  })
  process.send({ origin: server.origin })
}
main().catch(() => { process.exitCode = 1; process.disconnect() })
