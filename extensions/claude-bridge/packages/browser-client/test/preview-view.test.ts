import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPreviewView } from '../src/preview'
import type { PreviewState } from '../src/types'

// Minimal DOM: the view only creates, appends and clears plain containers.
class Element {
  children: Element[] = []
  append(child: Element) { this.children.push(child) }
  replaceChildren() { this.children = [] }
}
globalThis.document = { createElement: () => new Element() } as never

const descriptor = (revision: number, props: Record<string, unknown> = {}) => ({
  name: 'demo', entry: '/preview/remotes/demo/remoteEntry.js', exposedModule: './Panel', props, type: 'global' as const, revision,
})

function harness(hot = false) {
  let push!: (state: PreviewState) => void
  const mounts: { revision: number; build: string }[] = []
  const updates: unknown[] = []
  let unmounted = 0
  const view = createPreviewView({
    states: listener => { push = listener; return () => {} },
    render: async (_element, value, build) => {
      mounts.push({ revision: value.revision, build })
      return { hot, update: props => updates.push(props), unmount: () => { unmounted++ } }
    },
    rebuildDelayMs: 20,
  })
  return { view, push: (state: PreviewState) => push(state), mounts, updates, unmounted: () => unmounted }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('a burst during initial rendering keeps one mount and applies only the latest props', async () => {
  const h = harness()
  try {
    for (let i = 0; i < 50; i++) h.push({ descriptor: descriptor(1, { i }), build: 'b1', available: true })
    await settle()
    assert.equal(h.mounts.length, 1)
    assert.deepEqual(h.updates, [{ i: 49 }])
    assert.equal(h.view.status, 'ready')
  } finally { h.view.dispose() }
})

test('a remote without update remounts once for pending props and ignores stale errors', async () => {
  let push!: (state: PreviewState) => void
  const failures: Array<(error: Error) => void> = []
  const seen: unknown[] = []
  const view = createPreviewView({
    states: listener => { push = listener; return () => {} },
    render: async (_element, value, _build, failed) => {
      seen.push(value.props.i)
      failures.push(failed)
      return { unmount() {} }
    },
  })
  try {
    for (let i = 0; i < 5; i++) push({ descriptor: descriptor(1, { i }), build: 'b1', available: true })
    await settle()
    failures[0]!(new Error('late'))
    assert.equal(view.status, 'ready')
    assert.deepEqual(seen, [0, 4])
  } finally { view.dispose() }
})

test('mounts a revision, applies props in place, remounts on a new revision and clears on unmount', async () => {
  const h = harness()
  h.push({ descriptor: descriptor(1), build: 'b1', available: true })
  await settle()
  assert.equal(h.view.status, 'ready')
  h.push({ descriptor: descriptor(1, { title: 'x' }), build: 'b1', available: true })
  assert.deepEqual(h.updates, [{ title: 'x' }])
  h.push({ descriptor: descriptor(2), build: 'b1', available: true })
  await settle()
  assert.deepEqual(h.mounts.map(m => m.revision), [1, 2])
  h.push({ descriptor: descriptor(2), build: null, available: false })
  assert.equal(h.view.status, 'unavailable')
  h.push({ descriptor: null, build: null, available: false })
  assert.equal(h.view.status, 'empty')
  assert.equal(h.unmounted(), 2)
  h.view.dispose()
})

test('a non-HMR rebuild remounts after the quiet period; an HMR remote keeps its mount', async () => {
  const plain = harness(false)
  plain.push({ descriptor: descriptor(1), build: 'b1', available: true })
  await settle()
  plain.push({ descriptor: descriptor(1), build: 'b2', available: true })
  assert.equal(plain.mounts.length, 1)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.deepEqual(plain.mounts.map(m => m.build), ['b1', 'b2'])
  plain.view.dispose()

  const hot = harness(true)
  hot.push({ descriptor: descriptor(1), build: 'b1', available: true })
  await settle()
  hot.push({ descriptor: descriptor(1), build: 'b2', available: true })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(hot.mounts.length, 1)
  hot.view.dispose()
})

test('an unavailable server stops the pending rebuild and the mount in flight; its return mounts again', async () => {
  let push!: (state: PreviewState) => void
  const mounts: string[] = []
  let unmounted = 0
  let release: (() => void) | undefined
  const view = createPreviewView({
    states: listener => { push = listener; return () => {} },
    render: async (_element, _value, build) => {
      mounts.push(build)
      if (build === 'slow') await new Promise<void>(resolve => { release = resolve })
      return { update: () => {}, unmount: () => { unmounted++ } }
    },
    rebuildDelayMs: 20,
  })
  // A rebuild is pending when the server goes away: it must not fire.
  push({ descriptor: descriptor(1), build: 'b1', available: true })
  await settle()
  push({ descriptor: descriptor(1), build: 'b2', available: true })
  push({ descriptor: descriptor(1), build: null, available: false })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.deepEqual(mounts, ['b1'])
  assert.equal(view.status, 'unavailable')
  view.reload()
  assert.deepEqual(mounts, ['b1'], 'no reload against a server that is not there')
  // A mount in flight when the server goes away is abandoned, not shown.
  push({ descriptor: descriptor(2), build: 'slow', available: true })
  push({ descriptor: descriptor(2), build: null, available: false })
  release!()
  await settle()
  assert.equal(view.status, 'unavailable')
  assert.equal(unmounted, 2, 'the first mount and the abandoned one are both unmounted')
  // The server is back: the revision that never finished mounts now.
  push({ descriptor: descriptor(2), build: 'b3', available: true })
  await settle()
  assert.deepEqual(mounts, ['b1', 'slow', 'b3'])
  assert.equal(view.status, 'ready')
  view.dispose()
})