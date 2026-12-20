import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('file panel bytes, rename, offline folder loss and watch ownership', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('files', {
    create: {
      ids: ['invoke:file-tree:create-dir'],
      assertion: 'Browser SDK creates a directory on disk, distinguishes an existing folder and refuses a missing parent',
    },
    bytes: {
      ids: ['api:fileViewerRead', 'invoke:file-viewer:read', 'api:fileViewerWrite', 'invoke:file-viewer:write',
        'api:fileViewerReadBinary', 'invoke:file-viewer:read-binary'],
      assertion: 'UTF-8 write and read agree with disk bytes and size, binary read preserves invalid UTF-8',
    },
    tree: {
      ids: ['api:fileTreeListDir', 'invoke:file-tree:list-dir', 'api:fileTreeRename', 'invoke:file-tree:rename',
        'api:fileTreeWatch', 'send:file-tree:watch', 'api:onFileTreeChange', 'event:file-tree:change'],
      assertion: 'External creation updates the watched directory, rename moves disk bytes and listing preserves metadata',
    },
    resume: {
      ids: ['api:fileViewerWatch', 'send:file-viewer:watch', 'api:onFileViewerExternalChange', 'event:file-viewer:external-change',
        'forward:workspace/src/file-watches.ts#channel'],
      assertion: 'After an offline directory rename a surviving file watch still reports the new external content',
    },
    panel: {
      ids: ['send:workspace:file-panel', 'route:workspace:file-panel', 'event:workspace:files-state'],
      assertion: 'A second browser socket retains its own selection across reconnect without replacing the original view',
    },
    release: {
      ids: ['api:fileTreeUnwatch', 'send:file-tree:unwatch', 'api:fileViewerUnwatch', 'send:file-viewer:unwatch'],
      assertion: 'The same host view restores neither subscription after explicit removal and reconnect',
    },
  })
  const fixture = await previewFixture(t, { filePanel: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const open = async () => {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    const state = new Promise(resolve => page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.channel === 'workspace:files-state') resolve(frame.args[0])
    })))
    await fixture.openPage(page)
    return { page, state: await state }
  }
  const detach = async page => {
    const detached = fixture.waitForDetach()
    await page.close()
    await detached
  }
  const dir = join(fixture.root, 'files')
  const old = join(dir, 'old')
  await mkdir(old, { recursive: true })
  const file = join(dir, 'keep')
  const first = await open()
  const text = 'Привет 🙂\r\n'
  await evidence.prove('bytes', async () => {
    const bytes = Buffer.from([0, 255, 128, 13])
    const binary = join(dir, 'binary')
    await writeFile(binary, bytes)
    const result = await first.page.evaluate(async ({ file, text, binary }) => {
      const b = window.kaminBridge
      const written = await b.fileViewerWrite(file, text)
      return { written, read: await b.fileViewerRead(file), binary: await b.fileViewerReadBinary(binary) }
    }, { file, text, binary })
    assert.equal(result.written.size, Buffer.byteLength(text))
    assert.deepEqual(result.read, { ...result.written, content: text })
    assert.deepEqual(await readFile(file), Buffer.from(text))
    assert.deepEqual(Buffer.from(result.binary.base64, 'base64'), bytes)
    await first.page.evaluate(async ({ file, read }) => {
      const b = window.kaminBridge
      await b.fileViewerWrite(file, 'updated', read)
      try { await b.fileViewerWrite(file, 'stale', read) }
      catch (error) {
        if (!String(error).includes('File changed since read')) throw error
        return
      }
      throw new Error('Stale browser save succeeded')
    }, { file, read: result.read })
    assert.equal(await readFile(file, 'utf8'), 'updated')
    await writeFile(file, text)
  })
  await evidence.prove('tree', async () => {
    await first.page.evaluate(async dir => {
      const b = window.kaminBridge
      b.onFileTreeChange(e => { if (e.root === dir) window.changedPath = e.changedPath })
      b.fileTreeWatch(dir)
      await b.fileTreeListDir(dir)
    }, dir)
    const source = join(dir, 'new')
    const dest = join(dir, 'renamed')
    await writeFile(source, 'moved')
    await first.page.waitForFunction(path => window.changedPath === path, source)
    const rows = await first.page.evaluate(async ({ dir, source, dest }) => {
      const b = window.kaminBridge
      await b.fileTreeRename(source, dest)
      return b.fileTreeListDir(dir)
    }, { dir, source, dest })
    assert.equal(rows[0].isDir, true)
    assert.equal(rows.find(row => row.path === dest).size, 5)
    assert.equal(await readFile(dest, 'utf8'), 'moved')
    await assert.rejects(readFile(source), { code: 'ENOENT' })
  })
  await evidence.prove('panel', async () => {
    const entry = fileURLToPath(new URL('../../packages/browser-client/src/socket.ts', import.meta.url))
    const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
    await first.page.route('**/panel-sdk.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
    const panel = { version: 1, tabs: { chat: { files: [file], active: file,
      selection: { path: file, startLine: 1, endLine: 1, text: 'Привет', anchor: 0, head: 6 } } },
      previewModes: [], attachActiveFile: true }
    const detached = fixture.waitForDetach()
    const connect = async (id, state) => first.page.evaluate(async ({ id, state }) => {
      const { createBrowserSocket } = await import('/panel-sdk.js')
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.dispose(); reject(new Error('Missing panel snapshot')) }, 4000)
        const socket = createBrowserSocket({
          url: location.origin.replace(/^http/, 'ws') + '/bridge',
          fileViewIdentity: { get: () => id, set: value => { id = value } },
          onState(status) {
            if (status !== 'connected') return
            if (state) socket.postMessage({ kind: 'send', channel: 'workspace:file-panel', args: [state] })
            socket.postMessage({ kind: 'send', channel: 'workspace:sync', args: [{ syncId: 'panel' }] })
          },
        })
        socket.onHostMessage(frame => {
          if (frame.channel !== 'workspace:files-state') return
          clearTimeout(timer)
          socket.dispose()
          resolve(frame.args[0])
        })
        socket.connect()
      })
    }, { id, state })
    const cloned = await connect(first.state.id, panel)
    await detached
    assert.notEqual(cloned.id, first.state.id)
    assert.deepEqual(cloned.panel, panel)
    const done = fixture.waitForDetach()
    assert.deepEqual(await connect(cloned.id), cloned)
    await done
  })
  let second
  await evidence.prove('resume', async () => {
    await first.page.evaluate(async ({ file, old }) => {
      const b = window.kaminBridge
      b.fileViewerWatch(file)
      b.fileViewerWatch(old + '/gone')
      b.fileTreeWatch(old)
      await b.fileViewerRead(file)
    }, { file, old })
    await detach(first.page)
    await rename(old, join(dir, 'offline'))
    second = await open()
    assert.equal(second.state.id, first.state.id)
    assert.deepEqual(second.state.panel, first.state.panel)
    assert.deepEqual(second.state.files, [file])
    assert.deepEqual(second.state.trees, [dir])
    await second.page.evaluate(path => {
      window.kaminBridge.onFileViewerExternalChange(e => { if (e.path === path) window.changed = e.content })
    }, file)
    await writeFile(file, 'fresh')
    await second.page.waitForFunction(() => window.changed === 'fresh')
  })
  await evidence.prove('release', async () => {
    await second.page.evaluate(async ({ file, dir }) => {
      const b = window.kaminBridge
      b.fileViewerUnwatch(file)
      b.fileTreeUnwatch(dir)
      await b.fileViewerRead(file)
    }, { file, dir })
    await detach(second.page)
    const third = await open()
    assert.equal(third.state.id, first.state.id)
    assert.deepEqual(third.state.files, [])
    assert.deepEqual(third.state.trees, [])
    await detach(third.page)
  })
  await evidence.prove('create', async () => {
    // Directory creation is exposed by the SDK, not the bundled UI.
    const { page } = await open()
    const entry = fileURLToPath(new URL('../../packages/browser-client/src/index.ts', import.meta.url))
    const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
    await page.route('**/file-sdk.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
    const folder = join(dir, 'sdk')
    const result = await page.evaluate(async path => {
      const { createBridgeClient } = await import('/file-sdk.js')
      const client = createBridgeClient()
      await client.connect()
      try {
        const made = await client.files.createDirectory(path)
        const existing = await client.files.createDirectory(path)
        const refused = await client.files.createDirectory(path + '/missing/child').then(() => false, () => true)
        return { made, existing, refused }
      } finally { client.disconnect() }
    }, folder)
    const info = await stat(folder)
    assert.ok(info.isDirectory())
    assert.deepEqual(result.made, { created: true, path: folder, mtimeMs: info.mtimeMs })
    assert.deepEqual(result.existing, { ...result.made, created: false })
    assert.ok(result.refused)
    await assert.rejects(stat(join(folder, 'missing')), { code: 'ENOENT' })
  })
  await writeFixture(t, browser, 'files', { checks: evidence.finish() })
})
