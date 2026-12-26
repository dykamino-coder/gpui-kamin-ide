// The example of README.md, run as it is printed there: a real host with a
// view, in an empty home and without a server.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => {
  process.env.KAMIN_DISABLE_EXTERNAL_MCP = '1'
  return { dir: '' }
})
vi.mock('vscode', () => ({
  workspace: { workspaceFolders: [], onDidChangeWorkspaceFolders: () => ({ dispose() {} }) },
  window: {}, env: {}, commands: {}, Uri: {},
}))

// README:start
import type { ExtensionContext, Webview } from 'vscode'
import { BridgeHost } from '@kamin/bridge-host/bridge-host'

type Frame = { kind: string; [field: string]: unknown }

export function startHost(storage: string, version: string, show: (frame: Frame) => void) {
  const host = new BridgeHost(
    { globalStorageUri: { fsPath: storage }, extension: { packageJSON: { version } } } as ExtensionContext,
    { hostTraits: { place: 'the build machine', preview: false } },
  )
  let receive: (frame: Frame) => void = () => {}
  const page = {
    postMessage: async (frame: Frame) => { show(frame); return true },
    onDidReceiveMessage(listener: typeof receive) { receive = listener; return { dispose() {} } },
  } as unknown as Webview
  const attached = host.attach(page)
  host.setWebviewVisible(page, true)
  return {
    config: host.getConfigStore(),
    send: (frame: Frame) => { receive(frame) },
    stop() { attached.dispose(); host.dispose() },
  }
}
// README:end

const here = import.meta.dirname
const readme = () => fs.readFileSync(path.join(here, 'README.md'), 'utf8').replaceAll('\r\n', '\n')
beforeAll(() => { home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-readme-')) })
afterAll(() => { fs.rmSync(home.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) })

it('answers a page with the version and the saved settings', async () => {
  const frames: Frame[] = []
  const host = startHost(home.dir, '1.2.3', frame => { frames.push(frame) })
  try {
    await host.config.set({ ...host.config.get(), serverUrl: 'ws://127.0.0.1:1' })
    host.send({ kind: 'invoke', generation: 'load-1', id: 1, channel: 'get-version', args: [] })
    host.send({ kind: 'invoke', generation: 'load-1', id: 2, channel: 'get-config', args: [] })
    const reply = (id: number) => frames.find(frame => frame.kind !== 'event' && frame.id === id)
    await vi.waitFor(() => { expect(reply(2)).toBeDefined() })
    expect(reply(1)).toMatchObject({ result: '1.2.3' })
    expect(reply(2)).toMatchObject({ result: { serverUrl: 'ws://127.0.0.1:1' } })
  } finally {
    host.stop()
  }
})

it('is the example the README prints', () => {
  const source = fs.readFileSync(import.meta.filename, 'utf8').replaceAll('\r\n', '\n')
  const example = source.split('// README:start\n')[1]!.split('// README:end')[0]!
  expect(readme()).toContain('```ts\n' + example + '```')
})

it('names only entries the package has', () => {
  const { exports } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')) as { exports: object }
  const named = [...readme().matchAll(/^\| `([\w./-]+)`/gm)].map(match => './' + match[1]!)
  expect(named.length).toBeGreaterThan(20)
  expect(named.filter(entry => !(entry in exports))).toEqual([])
})
