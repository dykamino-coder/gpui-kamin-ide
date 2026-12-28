import { afterEach, expect, it, vi } from 'vitest'
import { TreeWatcher, type TreeSaid, type TreeWatch } from './tree-watcher'

// A stand-in that speaks the protocol of `kamin-search --watch`. A root named `die` ends it.
const STAND_IN = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { watch, unwatch, root, names } = JSON.parse(line)
  if (unwatch) return
  if (root === 'die') process.exit(3)
  if (root === 'refused') return console.log(JSON.stringify({ watch, event: 'failed', why: 'no such share' }))
  console.log(JSON.stringify({ watch, event: 'ready' }))
  if (names[0] === 'tell') console.log(JSON.stringify({ watch, event: 'changed' }))
}).on('close', () => process.exit(0))`

const open: TreeWatch[] = []
const watcher = () => new TreeWatcher(process.execPath, ['-e', STAND_IN])
const follow = (trees: TreeWatcher, root: string, names = ['skills']) => {
  const heard = vi.fn<(said: TreeSaid) => void>()
  const watch = trees.watch(root, { names }, heard)
  open.push(watch)
  return { watch, heard, events: () => heard.mock.calls.map(([said]) => said.event) }
}
const until = (check: () => void) => vi.waitFor(check, { timeout: 8000 })
afterEach(() => { for (const watch of open.splice(0)) watch.close() })

it('has one process for every root and ends it with the last watch', async () => {
  const trees = watcher()
  expect(trees.process).toBeNull()
  const one = follow(trees, 'one')
  const child = trees.process!
  const two = follow(trees, 'two')
  await until(() => { expect([...one.events(), ...two.events()]).toEqual(['ready', 'ready']) })
  expect(trees.process).toBe(child)
  one.watch.ask(['tell'])
  await until(() => { expect(one.events()).toEqual(['ready', 'ready', 'changed']) })
  expect(two.events()).toEqual(['ready'])
  one.watch.close()
  expect(trees.process).toBe(child)
  two.watch.close()
  expect(trees.process).toBeNull()
  await until(() => { expect(child.exitCode).toBe(0) })
})

it('starts the process again when it ends and says that something may be missing', async () => {
  const trees = watcher()
  const { events } = follow(trees, 'one')
  await until(() => { expect(events()).toEqual(['ready']) })
  const child = trees.process!
  child.kill()
  await until(() => { expect(events()).toEqual(['ready', 'ready']) })
  expect(trees.process).not.toBe(child)
})

it('gives up when the process ends again and again', async () => {
  const trees = watcher()
  const { heard, events } = follow(trees, 'die')
  await until(() => { expect(events()).toEqual(['failed']) })
  expect(heard.mock.calls[0]![0]).toMatchObject({ why: expect.stringContaining('ended (3)') })
  expect(trees.process).toBeNull()
})

it('tells of a root that cannot be watched and keeps no process for it', async () => {
  const trees = watcher()
  const { heard } = follow(trees, 'refused')
  await until(() => { expect(heard).toHaveBeenCalledWith({ event: 'failed', why: 'no such share' }) })
  expect(trees.process).toBeNull()
})
