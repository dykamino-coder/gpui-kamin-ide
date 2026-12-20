import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createPreviewRenderer } from '../src/preview'

// F38: the chunk globals a remote installs (webpack/rspack module factories)
// belong to the load that installed them and go with its last unmount.
/* eslint-disable @typescript-eslint/no-explicit-any -- a scripted page and federation host */
const globals = globalThis as any
const realFetch = globalThis.fetch
afterEach(() => {
  for (const key of Object.keys(globals)) if (/^(webpack|rspack)Chunk/.test(key)) delete globals[key]
  delete globals.location
  globalThis.fetch = realFetch
})

const react = { React: { createElement: () => null, Component: class {} }, ReactDOM: {}, ReactClient: { createRoot: () => ({ render() {}, unmount() {} }) },
  JSXRuntime: {}, JSXDevRuntime: {}, Refresh: { injectIntoGlobalHook() {}, register() {}, performReactRefresh() {}, createSignatureFunctionForTransform() {} },
  version: '19.0.0' } as any
const descriptor = (name: string) => ({ name, entry: `/preview/remotes/${name}/remoteEntry.js`, exposedModule: './Panel', props: {}, type: 'global' as const, revision: 1 })
const chunk = (name: string) => `webpackChunk${name}`

function renderer(fail = false) {
  globals.location = new URL('http://page.test/')
  globalThis.fetch = (async () => new Response('')) as unknown as typeof fetch
  let loading = ''
  const renderRemote = createPreviewRenderer({ react, federation: {
    init() {},
    registerRemotes(remotes) { loading = remotes[0]!.entry },
    async loadRemote(id: string) {
      const name = id.split('/')[0]!
      // The remote's container installs its chunk queue with module factories.
      globals[chunk(name)] = [[['factory'], { [loading]: () => {} }]]
      if (fail) throw new Error('remote failed')
      return { mount: () => () => {} } as never
    },
  } })
  return (name: string) => renderRemote({} as HTMLElement, descriptor(name), 'b1', () => {}, () => {}, () => {})
}

test('unmounting a preview removes the module factories its remote installed', async () => {
  const render = renderer()
  const first = await render('alpha')
  assert.ok(Array.isArray(globals[chunk('alpha')]))
  first.unmount()
  assert.equal(chunk('alpha') in globals, false)
})

test('previews of many remotes in one page leave nothing behind once unmounted', async () => {
  const render = renderer()
  for (const name of ['one', 'two', 'three']) (await render(name)).unmount()
  assert.deepEqual(Object.keys(globals).filter(key => key.startsWith('webpackChunk')), [])
})

test('a newer load of the same remote owns its globals: the older unmount leaves them', async () => {
  const render = renderer()
  const older = await render('alpha')
  const newer = await render('alpha')
  const installed = globals[chunk('alpha')]
  older.unmount()
  assert.equal(globals[chunk('alpha')], installed)
  newer.unmount()
  assert.equal(chunk('alpha') in globals, false)
})

test('a remote that fails to load leaves no module factories', async () => {
  const render = renderer(true)
  await assert.rejects(render('broken'), /remote failed/)
  assert.equal(chunk('broken') in globals, false)
})
