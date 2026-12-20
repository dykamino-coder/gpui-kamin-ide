import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createBrowserEnvironment } from '../src/browser-environment.js'
import type { HostAttachment, WorkspaceBackend } from '../src/protocol.js'
import type { InvokeFrame, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

test('noninteractive notifications release immediately and cannot exhaust picker capacity', async () => {
  const browser = createBrowserEnvironment({ root: os.tmpdir(), timeoutMs: 20 })
  const outputs: HostFrame[] = []
  let completed = 0
  const view = browser.wrap({ attach() { return {
    async receive(frame) {
      if (frame.kind !== 'invoke') return
      if (frame.channel === 'notify') { await browser.environment.message('error', 'Actual cause', []); completed++ }
      else await assert.rejects(browser.environment.pickPaths({ canSelectFolders: true }), /timed out/)
    }, dispose() {},
  } } }).attach({ async postMessage(frame) { outputs.push(frame); return true } })
  const notices = Array.from({ length: 40 }, (_, i) => view.receive({ kind: 'invoke', channel: 'notify', id: i + 1, generation: 'doc', args: [] }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(completed, 40)
  await view.receive({ kind: 'invoke', channel: 'picker', id: 41, generation: 'doc', args: [] })
  await Promise.all(notices)
  assert.equal(outputs.filter(frame => frame.channel === 'workspace:effect').length, 41)
  assert.ok(outputs.some(frame => frame.channel === 'workspace:effect-cancel'))
  view.dispose()
})

test('closing an owner retires only its current shortcuts and nested decisions', async () => {
  const browser = createBrowserEnvironment({ root: os.tmpdir() })
  const events: HostFrame[] = []
  const view = browser.wrap({ attach() { return { async receive() {}, dispose() {} } } })
    .attach({ async postMessage(frame) { events.push(frame); return true } })
  const notices = browser.environment.notices!
  const prompt = (owner: string) => notices.show('Review', { owner }, 'Open')
  const first = prompt('tab/a/question/x')
  const second = prompt('tab/a/question/x')
  const other = prompt('tab/ab/question/x')
  const decision = notices.show('Resume?', { owner: 'tab/a/resume' }, 'Yes', 'No')
  const shown = events.filter(frame => frame.channel === 'workspace:effect')
    .map(frame => (frame.args as { id: string, payload: { shortcut: boolean } }[])[0])
  assert.deepEqual(shown.map(item => item.payload.shortcut), [true, true, true, false])
  notices.close('tab/a')
  assert.deepEqual(await Promise.all([first, second, decision]), [undefined, undefined, undefined])
  assert.deepEqual(events.filter(frame => frame.channel === 'workspace:effect-cancel').map(frame => frame.args),
    [0, 1, 3].map(i => [shown[i].id]))
  await view.receive({ kind: 'send', channel: 'workspace:effect-result', args: [shown[2].id, 'Open'] })
  assert.equal(await other, 'Open')
  view.dispose()
})

test('timed shortcuts age out without a reply and leave all decision slots available', async () => {
  const browser = createBrowserEnvironment({ root: os.tmpdir(), timeoutMs: 100 })
  const events: HostFrame[] = []
  const view = browser.wrap({ attach() { return { async receive() {}, dispose() {} } } })
    .attach({ async postMessage(frame) { events.push(frame); return true } })
  const message = browser.environment.message
  const shortcuts = Array.from({ length: 12 }, () => message('info', 'Done', ['Open'], 8000))
  assert.equal(events.filter(e => e.channel === 'workspace:effect-cancel').length, 4)
  const choices = Array.from({ length: 32 }, () => message('info', 'Confirm?', ['Yes']))
  const decisions = events.filter(e => e.channel === 'workspace:effect').slice(12)
  assert.equal(decisions.length, 32)
  for (const frame of decisions) {
    const { id } = (frame.args as { id: string }[])[0]
    await view.receive({ kind: 'send', channel: 'workspace:effect-result', args: [id, 'Yes'] })
  }
  assert.deepEqual(await Promise.all(choices), Array(32).fill('Yes'))
  assert.deepEqual(await Promise.all(shortcuts), Array(12).fill(undefined))
  assert.equal(events.filter(e => e.channel === 'workspace:effect-cancel').length, 12)
  view.dispose()
})

test('background completion after detach can still reach an open page', async () => {
  const browser = createBrowserEnvironment({ root: os.tmpdir() })
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  const backend = browser.wrap({ attach() { return {
    async receive() {
      await gate
      assert.equal(await browser.environment.message('info', 'Finished', ['Open'], 8000), 'Open')
      await assert.rejects(browser.environment.clipboard.readText(), /closed/)
    }, dispose() {},
  } } })
  const first = backend.attach({ async postMessage() { return false } })
  const second = backend.attach({ async postMessage(frame) {
    const { id } = (frame.args as { id: string }[])[0]
    await second.receive({ kind: 'send', channel: 'workspace:effect-result', args: [id, 'Open'] })
    return true
  } })
  const task = first.receive({ kind: 'send', channel: 'background', args: [] })
  first.dispose()
  resume()
  await task
  second.dispose()
})

test('browser environment delegates tool history to the shared host', async () => {
  const received: unknown[] = []
  const backend = createBrowserEnvironment({ root: os.tmpdir() }).wrap({ attach() { return {
    async receive(frame) { received.push(frame) }, dispose() {},
  } } })
  const view = backend.attach({ async postMessage() { throw new Error('Unexpected local broadcast') } })
  const frame = { kind: 'send' as const, channel: 'toolusage:open', args: ['Read'] }
  await view.receive(frame)
  assert.deepEqual(received, [frame])
  view.dispose()
  await assert.rejects(view.receive(frame), /closed/)
  assert.equal(received.length, 1)
})

test('browser environment owns file effects and replies per view without disposing the backend', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridgeweb-environment-'))
  t.after(async () => {
    assert.equal(await fs.realpath(path.dirname(root)), await fs.realpath(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-environment-'))
    await fs.rm(root, { recursive: true, force: true })
  })
  const browser = createBrowserEnvironment({ root, timeoutMs: 1000 })
  let disposed = 0
  let selected: string[] | undefined
  let exportPath = ''
  const backend: WorkspaceBackend = { attach(view) {
    return {
      async receive(frame) {
        if (frame.kind !== 'invoke') return
        let result: unknown
        try {
          if (frame.channel === 'clipboard') result = await browser.environment.clipboard.readText()
          else if (frame.channel === 'upload') {
            selected = await browser.environment.pickPaths({ canSelectFiles: true, canSelectMany: true })
            result = selected
          } else if (frame.channel === 'download') {
            exportPath = (await browser.environment.savePath({ defaultUri: { fsPath: '/arbitrary/export.txt' } }))!
            await fs.writeFile(exportPath, 'actual exported bytes')
            result = { ok: true }
          } else if (frame.channel === 'folder') result = await browser.environment.pickPaths({ canSelectFolders: true })
          await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result })
        } catch (error) {
          await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: false, error: String(error) })
        }
      },
      dispose() { disposed++ },
    }
  } }
  const outputs: HostFrame[][] = [[], []]
  const views = outputs.map(out => browser.wrap(backend).attach({ async postMessage(frame) { out.push(frame); return true } }))
  const invoke = (channel: string, id = 1): InvokeFrame => ({ kind: 'invoke', channel, id, generation: 'document', args: [] })
  const effect = async (index: number, operation: string) => {
    for (let count = 0; count < 100; count++) {
      const found = outputs[index].find(frame => frame.channel === 'workspace:effect' && (frame.args as any[])[0].operation === operation)
      if (found) return (found.args as any[])[0]
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Missing ${operation}`)
  }
  const answer = (view: HostAttachment, id: string, value: unknown) => view.receive({ kind: 'send', channel: 'workspace:effect-result', args: [id, value] })

  const copying = views[0].receive(invoke('clipboard'))
  const clipboard = await effect(0, 'clipboard-read')
  await answer(views[1], clipboard.id, 'other view')
  assert.equal(outputs[0].some(frame => frame.kind === 'invoke-reply'), false)
  await answer(views[0], clipboard.id, 'correct view')
  await copying
  assert.equal(outputs[0].at(-1)?.result, 'correct view')
  assert.equal(outputs[1].length, 0)

  const uploading = views[0].receive(invoke('upload', 2))
  const upload = await effect(0, 'upload')
  await answer(views[0], upload.id, [{ name: '../../note.txt', base64: Buffer.from('uploaded bytes').toString('base64') }])
  await uploading
  assert.ok(selected?.[0].startsWith(path.join(root, '.bridge-uploads') + path.sep))
  assert.equal(await fs.readFile(selected![0], 'utf8'), 'uploaded bytes')
  assert.equal(path.basename(selected![0]), '.._.._note.txt')

  const downloading = views[0].receive(invoke('download', 3))
  const download = await effect(0, 'download')
  assert.equal(download.payload.name, 'export.txt')
  assert.equal(Buffer.from(download.payload.base64, 'base64').toString(), 'actual exported bytes')
  assert.equal(outputs[0].some(frame => frame.kind === 'invoke-reply' && frame.id === 3), false)
  await answer(views[0], download.id, true)
  await downloading
  assert.equal(outputs[0].at(-1)?.ok, true)
  await assert.rejects(fs.stat(path.dirname(exportPath)), { code: 'ENOENT' })

  const uploadArgs = [Buffer.from('drop bytes').toString('base64'), 'drop.txt', 'stable-upload-operation']
  await views[0].receive({ ...invoke('save-dropped-file', 4), args: uploadArgs })
  const dropped = outputs[0].at(-1)?.result as string
  assert.equal(await fs.readFile(dropped, 'utf8'), 'drop bytes')
  assert.ok(dropped.startsWith(path.join(root, '.bridge-uploads') + path.sep))
  const beforeRetry = await fs.readdir(path.join(root, '.bridge-uploads'), { recursive: true })
  await views[0].receive({ ...invoke('save-dropped-file', 5), args: uploadArgs })
  assert.equal(outputs[0].at(-1)?.result, dropped, 'lost acknowledgement must reuse the physical file')
  assert.deepEqual(await fs.readdir(path.join(root, '.bridge-uploads'), { recursive: true }), beforeRetry)

  const choosing = views[1].receive(invoke('folder'))
  await effect(1, 'container-folder')
  views[1].dispose()
  await choosing
  assert.equal(outputs[1].at(-1)?.ok, false)
  assert.match(String(outputs[1].at(-1)?.error), /view closed/)
  assert.equal(disposed, 1)
  views[0].dispose()
})

test('browser environment rejects invalid uploads, native effects, unsafe URLs and abandoned requests', async () => {
  const browser = createBrowserEnvironment({ root: os.tmpdir(), timeoutMs: 10 })
  await assert.rejects(browser.environment.openDocument('/workspace/file'), /KaminIDE host feature, not Bridge/)
  await assert.rejects(browser.environment.openExternal('file:///etc/passwd'), /Unsupported external URL/)
  await assert.rejects(browser.environment.clipboard.readText(), /originating view/)
  let result: HostFrame | undefined
  const wrapped = browser.wrap({ attach(view) { return {
    async receive(frame) {
      await assert.rejects(browser.environment.clipboard.readText(), /timed out/)
      if (frame.kind === 'invoke') await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true })
    }, dispose() {},
  } } }).attach({ async postMessage(frame) { result = frame; return true } })
  await wrapped.receive({ kind: 'invoke', channel: 'clipboard', id: 1, generation: 'doc', args: [] })
  assert.equal(result?.ok, true)
  await wrapped.receive({ kind: 'invoke', channel: 'save-dropped-file', id: 2, generation: 'doc', args: ['!!!!', 'bad.txt'] })
  assert.equal(result?.ok, false)
  assert.match(String(result?.error), /encoding/)
  wrapped.dispose()
})
