import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: () => {} } }))

import { pageHostOf, settle, type TestFrame as Frame } from './bridge-host.test-support'
import { catchUp, resyncParts } from './catch-up'
import { FIRST_PAUSE_MS } from './view-resyncs'

// Live 01.01, the Zen mode: a chat that had been answered while its page was
// hidden came on the screen with the old engine and without the answer, and
// stood like that for 350 ms. KaminIDE can only keep an old picture back if it
// knows which page has one, and until when.

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

type Send = (channel: string, ...args: unknown[]) => void

function stand() {
  const said: string[] = []
  const state = { takes: true, name: 'A', revision: 1, held: undefined as Promise<void> | undefined }
  const { host, attach } = pageHostOf({ tabs: {
    tabListSnapshot: () => ({ tabs: [{ id: 'a', name: state.name }], revision: state.revision, generation: 'g' }),
    getConnection: (id: string) => (id === 'a' ? {
      replayJsonlToRenderer: ({ to }: { to: Send }) => { to('jsonl-entries', 'a', [{ uuid: 'answer' }]) },
    } : undefined),
  } })
  host.setResyncHandler((views, shown) => {
    said.push(shown ? 'asked as shown' : 'asked')
    host.runResync(views, send => catchUp(host as never, views, resyncParts('a'), send))
  })
  const { view } = attach('chat', { one: { chat: () => 'a' } }, async (frame: Frame) => {
    await state.held
    if (!state.takes) return false
    if (frame.channel === 'jsonl-entries') said.push('rows')
    return true
  })
  let outdated = false
  Object.defineProperty(view, 'outdated', { get: () => outdated, set: (missed: boolean) => {
    if (missed !== outdated) said.push(missed ? 'outdated' : 'current')
    outdated = missed
  } })
  const show = async (on: boolean) => { host.setWebviewVisible(view as never, on); await settle() }
  return { host, said, state, show }
}

it('a hidden page is outdated from what it missed first until it has taken all of it', async () => {
  const f = stand()
  await f.show(true)
  f.said.length = 0
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'seen' }])
  await settle()
  await f.show(false)
  expect(f.said, 'it has everything').toEqual(['rows'])
  for (let i = 0; i < 20; i++) f.host.broadcast('jsonl-entries', 'a', [{ uuid: `m${i}` }])
  await settle()
  expect(f.said, 'said once, and a hidden page does nothing').toEqual(['rows', 'outdated'])
  await f.show(true)
  expect(f.said).toEqual(['rows', 'outdated', 'asked as shown', 'rows', 'current'])
  await f.show(false)
  await f.show(true)
  expect(f.said, 'nothing missed, nothing asked').toHaveLength(5)
})

it('a page that refuses its catch-up stays outdated until one is taken', async () => {
  const f = stand()
  await f.show(true)
  await f.show(false)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'missed' }])
  f.state.takes = false
  f.said.length = 0
  await f.show(true)
  expect(f.said).toEqual(['asked as shown'])
  f.state.takes = true
  vi.advanceTimersByTime(FIRST_PAUSE_MS)
  await settle()
  expect(f.said, 'the repeat is no reveal: it may gather').toEqual(['asked as shown', 'asked', 'rows', 'current'])
})

it('hidden again before it has caught up, it is outdated still', async () => {
  const f = stand()
  await f.show(true)
  await f.show(false)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'missed' }])
  f.host.setResyncHandler(() => {})
  f.said.length = 0
  await f.show(true)
  await f.show(false)
  expect(f.said).toEqual([])
})

it('hidden while it takes its catch-up, it is outdated still and takes the next one', async () => {
  const f = stand()
  await f.show(true)
  await f.show(false)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'missed' }])
  f.said.length = 0
  let release = () => {}
  f.state.held = new Promise<void>(resolve => { release = resolve })
  await f.show(true)
  await f.show(false)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'one more' }])
  f.state.held = undefined
  release()
  await settle()
  expect(f.said).not.toContain('current')
  f.said.length = 0
  await f.show(true)
  expect(f.said).toEqual(['asked as shown', 'rows', 'current'])
})

it('hidden while it is behind on the screen, it is outdated', async () => {
  const f = stand()
  await f.show(true)
  f.state.takes = false
  f.said.length = 0
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'refused' }])
  await settle()
  expect(f.said, 'a page on the screen is not covered').toEqual(['asked'])
  await f.show(false)
  expect(f.said).toEqual(['asked', 'outdated'])
  f.state.takes = true
  await f.show(true)
  expect(f.said).toEqual(['asked', 'outdated', 'asked as shown', 'rows', 'current'])
})

it('a change in another chat leaves a hidden page as it is', async () => {
  const f = stand()
  const told = (mine: string) => {
    f.state.name = mine
    f.host.broadcast('tab:list-changed', [{ id: 'a', name: mine }, { id: 'b', name: `B${++f.state.revision}` }], f.state.revision, 'g')
  }
  await f.show(true)
  told('A')
  await settle()
  await f.show(false)
  f.said.length = 0
  for (let i = 0; i < 5; i++) {
    f.host.broadcast('mcp-servers-changed', [])
    told('A')
  }
  await f.show(true)
  expect(f.said).toEqual([])
  await f.show(false)
  told('A, renamed')
  await settle()
  expect(f.said).toEqual(['outdated'])
  await f.show(true)
  expect(f.said).toEqual(['outdated', 'asked as shown', 'rows', 'current'])
})

it('a hidden page that missed what no catch-up brings takes the next list', async () => {
  const f = stand()
  const list = () => { f.host.broadcast('tab:list-changed', [{ id: 'a', name: 'A' }], ++f.state.revision, 'g') }
  await f.show(true)
  list()
  await settle()
  await f.show(false)
  f.said.length = 0
  f.host.broadcast('session:activity', 'a', { state: 'idle' })
  list()
  await settle()
  expect(f.said).toEqual(['outdated'])
})
