// @vitest-environment jsdom
// A fresh module graph models a replacement page. Only the host and Storage survive it.
import { afterEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

type Listener = (...args: unknown[]) => void
const h = vi.hoisted(() => ({ ask: vi.fn(), listeners: new Map<string, Listener>() }))
vi.mock('../lib/bridge-transport', () => ({ invShown: h.ask, sub: (name: string, fn: Listener) => {
  h.listeners.set(name, fn)
  return () => h.listeners.delete(name)
} }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))

const settle = async () => { for (let i = 0; i < 16; i++) await Promise.resolve() }
function host(text = 'saved ') {
  const state = { revision: 1, value: { text, attachments: [] } as WorkspaceDraft }
  const writes: string[] = []
  let read: () => Promise<void> = async () => {}
  let lost = false, dropped = false
  let receipt = Promise.resolve()
  h.ask.mockImplementation(async (channel, _id, base, patch) => {
    if (channel === 'workspace:draft:get') { await read(); return structuredClone(state) }
    if (channel !== 'workspace:draft:update') throw Error(channel)
    if (dropped) return new Promise(() => {})
    const accepted = base === state.revision
    if (accepted) {
      writes.push(patch.text)
      state.revision++
      state.value = { ...state.value, ...patch }
    }
    if (lost) return new Promise(() => {})
    const reply = { accepted, state: structuredClone(state) }
    await receipt
    return reply
  })
  return {
    state, writes,
    loseReply() { lost = true },
    delayReceipt() {
      let reply!: () => void
      receipt = new Promise<void>(resolve => { reply = resolve })
      return reply
    },
    dropWrites(value: boolean) { dropped = value },
    fail() { read = async () => { throw Error('offline') } },
    online() { read = async () => {} },
    delay() {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      read = () => gate
      return () => { read = async () => {}; release() }
    },
  }
}

async function page(native: boolean, id = 'tab', account = 'account', chatKey = 'chat') {
  vi.resetModules()
  const { render } = await import('preact')
  const { useInputDraft } = await import('../components/input-bar/useInputDraft')
  const { tabs, activeTabId } = await import('../signals/tabs')
  const { connectDrafts } = await import('./drafts')
  const { keepChoicesIn } = await import('./draft-choices')
  if (native) keepChoicesIn(() => localStorage)
  connectDrafts()
  tabs.value = [{ id, account, chatKey } as TabInfo]
  activeTabId.value = id
  const el = document.createElement('textarea'), root = document.createElement('div')
  function Input() {
    useInputDraft({ tabId: id, textareaRef: { current: el }, setHasText() {} })
    return null
  }
  render(<Input />, root)
  const events = new Map(h.listeners)
  return {
    el,
    state: events.get('workspace:draft:state')!,
    closeTab() {
      events.get('tab:list-changed')!([])
      tabs.value = []
      render(null, root)
    },
    unmount() { render(null, root) },
    type(text: string) {
      expect(el.readOnly).toBe(false)
      el.value = text
      el.dispatchEvent(new Event('input', { bubbles: true }))
    },
    end() {
      if (native) Reflect.get(window, '__kaminLeaving')()
      window.dispatchEvent(new Event('pagehide'))
      render(null, root)
    },
  }
}

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear() })

for (const native of [false, true]) {
  const name = native ? 'program' : 'browser'
  it(name + ' hands a new chat to a different tab once the host gives it a key', async () => {
    const server = host()
    server.dropWrites(true)
    const a = await page(native, 'tab', 'account', '')
    await settle()
    a.type('first edit')
    const { tabs } = await import('../signals/tabs')
    tabs.value = [{ ...tabs.value[0]!, chatKey: 'chat' }]
    a.end()
    sessionStorage.clear()
    server.dropWrites(false)
    const back = await page(native, 'another tab')
    await settle()
    expect(back.el.value).toBe('first edit')
    expect(server.state.value.text).toBe('first edit')
    back.end()
  })

  it(name + ' recovers a refused first draft when the chat key arrives on reload', async () => {
    const server = host()
    const file = { path: '/a.png', name: 'a.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }
    server.state.value.attachments.push(file)
    server.dropWrites(true)
    const a = await page(native, 'tab', 'account', '')
    await settle()
    a.type('pending')
    a.end()
    sessionStorage.clear()
    const other = await page(native, 'tab', 'another account')
    await settle()
    expect(other.el.value).toBe('saved ')
    other.end()
    server.dropWrites(false)
    const back = await page(native)
    await settle()
    expect(back.el.value).toBe('pending')
    expect(server.state.value).toEqual({ text: 'pending', attachments: [file] })
    expect(localStorage.length + sessionStorage.length).toBe(0)
    back.end()
  })

  for (const delivered of [false, true]) {
    it.each(['more', 'erase', 'send'])(name + ' keeps the last edit (%s) after closing, first write delivered = ' + delivered, async action => {
      const server = host()
      const read = server.delay()
      const reply = server.delayReceipt()
      server.dropWrites(!delivered)
      const a = await page(native)
      a.type('abc')
      read()
      await settle()
      expect(a.el.value).toBe('saved abc')
      const wanted = action === 'more' ? 'saved abcde' : ''
      if (action === 'send') (await import('../lib/draft-owner')).resetOwnedDraft('tab')
      else a.type(wanted)
      a.closeTab()
      reply()
      await settle()
      a.end()
      sessionStorage.clear()
      server.dropWrites(false)
      const b = await page(native, 'back')
      expect(b.el.value).toBe(wanted)
      await settle()
      expect(b.el.value).toBe(wanted)
      expect(server.state.value.text).toBe(wanted)
      b.end()
    })
  }

  it(name + ' continues editing a recovered draft before the next read', async () => {
    const server = host()
    const a = await page(native)
    await settle()
    const reply = server.delayReceipt()
    a.type('saved first')
    a.closeTab()
    a.end()
    const read = server.delay()
    const b = await page(native, 'back')
    expect(b.el.value).toBe('saved first')
    b.type('saved second')
    reply()
    read()
    await settle()
    expect(server.state.value.text).toBe('saved second')
    b.end()
  })

  it(name + ' writes a preview once during typing and restores it after window close', async () => {
    const server = host()
    const dataUri = 'data:image/png;base64,' + 'A'.repeat(65536)
    const file = { path: '/demo.png', name: 'demo.png', ext: 'png', dataUri }
    server.state.value.attachments.push(file)
    server.dropWrites(true)
    const a = await page(native)
    await settle()
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    for (const edit of ['a', 'ab', 'abc']) a.type(edit)
    expect(writes.mock.calls.filter(([, value]) => value.includes(dataUri))).toHaveLength(1)
    a.end()
    sessionStorage.clear()
    server.dropWrites(false)
    const b = await page(native, 'again')
    await settle()
    expect(b.el.value).toBe('abc')
    expect(server.state.value).toEqual({ text: 'abc', attachments: [file] })
    expect(localStorage.length + sessionStorage.length).toBe(0)
    b.end()
  })

  it.each(['', 'different'])(name + ' keeps the next draft through two closes with host text "%s"', async other => {
    const server = host()
    const a = await page(native)
    await settle()
    const reply = server.delayReceipt()
    a.type('saved abc')
    await settle()
    expect(server.state.value.text).toBe('saved abc')
    ;(await import('../lib/draft-owner')).resetOwnedDraft('tab')
    // A restarted host has the revision on disk, without the in-memory clear marker.
    server.state.revision++
    server.state.value.text = other
    a.type('new')
    a.end()
    reply()
    for (const id of ['next', 'again']) {
      sessionStorage.clear()
      const back = await page(native, id)
      await settle()
      expect(back.el.value).toBe('new')
      expect(server.state.value.text).toBe(other || 'new')
      back.end()
    }
  })

  it.each([false, true])(name + ' keeps typing once, first read finished before exit = %s', async arrive => {
    const { delay, writes, state } = host()
    const release = delay()
    const a = await page(native)
    a.type('new words')
    if (arrive) release()
    await settle()
    expect(a.el.value).toBe(arrive ? 'saved new words' : 'new words')
    a.end()
    release()
    await settle()
    expect(writes).toHaveLength(arrive ? 1 : 0)
    const b = await page(native, 'reopened')
    await settle()
    expect(b.el.value).toBe('saved new words')
    expect(state.value.text).toBe('saved new words')
    expect(writes).toEqual(['saved new words'])
    b.end()
    const c = await page(native, 'reopened')
    await settle()
    expect(c.el.value).toBe('saved new words')
    expect(writes).toHaveLength(1)
    c.end()
  })

  it(name + ' keeps edits through a failed read and another never-ending one', async () => {
    const server = host('same')
    server.fail()
    const a = await page(native)
    a.type('sam')
    await settle()
    a.end()
    const release = server.delay()
    const b = await page(native)
    expect(b.el.value).toBe('sam')
    b.type('same')
    b.end()
    expect(server.writes).toHaveLength(0)
    release()
    const c = await page(native)
    await settle()
    expect(c.el.value).toBe('samesame')
    expect(server.writes).toEqual(['samesame'])
    c.end()
  })

  it(name + ' never gives early words to another chat or account reusing the tab id', async () => {
    const { delay } = host()
    delay()
    const a = await page(native)
    a.type('mine')
    a.end()
    for (const [account, key] of [['elsewhere', 'chat'], ['account', 'different']]) {
      const other = await page(native, 'tab', account, key)
      expect(other.el.value).toBe('')
      other.end()
    }
    const back = await page(native, 'new-tab')
    expect(back.el.value).toBe('mine')
    back.type('')
    back.end()
    const empty = await page(native)
    expect(empty.el.value).toBe('')
    empty.end()
  })

  it(name + ' does not append again when only the save reply went missing', async () => {
    const server = host()
    server.loseReply()
    const release = server.delay()
    const a = await page(native)
    a.type('word')
    release()
    await settle()
    expect(server.state.value.text).toBe('saved word')
    a.end()
    const b = await page(native)
    await settle()
    expect(b.el.value).toBe('saved word')
    expect(server.writes).toEqual(['saved word'])
    b.end()
  })
}

it('a detached page cannot append the same words when its first read finishes last', async () => {
  const server = host()
  const release = server.delay()
  const a = await page(true)
  a.type('new')
  a.unmount()
  server.online()
  const b = await page(true)
  await settle()
  expect(b.el.value).toBe('saved new')
  release()
  await settle()
  expect(server.writes).toEqual(['saved new'])
  b.end()
})

it('keeps stored attachments, and drops the suffix on confirmation even when the large checkpoint fails', async () => {
  const server = host()
  const release = server.delay()
  const file = { path: '/photo.png', name: 'photo.png', ext: 'png' }
  server.state.value.attachments.push(file)
  const a = await page(true)
  a.type('new')
  const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('full') })
  release()
  await settle()
  quota.mockRestore()
  expect(server.state.value.attachments).toEqual([file])
  a.end()
  const b = await page(true)
  await settle()
  expect(b.el.value).toBe('saved new')
  expect(server.writes).toEqual(['saved new'])
  b.end()
})

it('remembers the last edit when storage fills during the first read', async () => {
  const server = host()
  const release = server.delay()
  const a = await page(true)
  a.type('old')
  const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('full') })
  a.type('new')
  const { choiceWarning } = await import('./draft-choices')
  expect(choiceWarning('tab')).toContain('Keep it open')
  quota.mockRestore()
  release()
  await settle()
  expect(a.el.value).toBe('saved new')
  expect(server.writes).toEqual(['saved new'])
  expect(choiceWarning('tab')).toBe('')
  a.end()
})

it('a fresh browser session finds the closed window’s words without sharing a live editor', async () => {
  const server = host()
  const release = server.delay()
  const a = await page(false)
  a.type('first')
  expect(localStorage.length).toBe(0)
  a.end()
  sessionStorage.clear()
  const b = await page(false, 'fresh')
  expect(b.el.value).toBe('first')
  release()
  await settle()
  expect(server.writes).toEqual(['saved first'])
  expect(localStorage.length).toBe(0)
  b.end()
})

it('retries the combined draft if the browser closed between reading and saving', async () => {
  const server = host()
  const release = server.delay()
  server.dropWrites(true)
  const a = await page(false)
  a.type('first')
  release()
  await settle()
  expect(a.el.value).toBe('saved first')
  a.end()
  sessionStorage.clear()
  server.dropWrites(false)
  const b = await page(false, 'again')
  await settle()
  expect(b.el.value).toBe('saved first')
  expect(server.writes).toEqual(['saved first'])
  b.end()
})

for (const native of [true, false]) {
  const name = native ? 'program' : 'browser'
  it.each(['waiting', 'sent', 'refused'])(name + ' keeps the draft when the tab closes while %s', async phase => {
    const server = host()
    const release = server.delay()
    const a = await page(native)
    a.type('mine')
    if (phase === 'refused') h.ask.mockRejectedValueOnce(Error('write refused'))
    else server.dropWrites(true)
    if (phase !== 'waiting') release()
    await settle()
    a.closeTab()
    a.end()
    sessionStorage.clear()
    server.dropWrites(false)
    release()
    const b = await page(native, 'reopened')
    await settle()
    expect(b.el.value).toBe('saved mine')
    expect(server.writes).toEqual(['saved mine'])
    b.end()
  })

  it(name + ' appends once to the latest state in a batch, keeping its attachments', async () => {
    const server = host()
    const release = server.delay()
    const a = await page(native)
    a.type('word')
    const file = { path: '/image.png', name: 'image.png', ext: 'png' }
    server.state.value.attachments.push(file)
    a.state('tab', { ...structuredClone(server.state), manifest: 'same' })
    server.state.revision++
    server.state.value.text = 'newer '
    a.state('tab', { revision: 2, manifest: 'same', value: { text: 'newer ' } })
    expect(a.el.value).toBe('newer word')
    release()
    await settle()
    expect(server.writes).toEqual(['newer word'])
    expect(server.state.value.attachments).toEqual([file])
    a.end()
  })
}

it.each(['', 'abcde'])('the retiring view cannot commit the next editor’s words before edit "%s"', async edit => {
  const server = host()
  const first = server.delay()
  const a = await page(true)
  a.type('abc')
  Reflect.get(window, '__kaminLeaving')()
  a.unmount()
  const second = server.delay()
  const b = await page(true)
  expect(b.el.value).toBe('abc')
  b.type('abcd')
  first()
  await settle()
  expect(server.writes).toEqual([])
  b.type(edit)
  b.state('tab', structuredClone(server.state))
  second()
  await settle()
  expect(b.el.value).toBe('saved ' + edit)
  expect(server.writes).toEqual(edit ? ['saved ' + edit] : [])
  b.end()
})

it('a receipt in a retiring view cannot erase the replacement’s edit', async () => {
  const server = host()
  const read = server.delay()
  const reply = server.delayReceipt()
  const a = await page(true)
  a.type('abc')
  read()
  await settle()
  Reflect.get(window, '__kaminLeaving')()
  a.unmount()
  const resume = server.delay()
  const b = await page(true)
  expect(b.el.value).toBe('saved abc')
  b.type('saved abcde')
  reply()
  await settle()
  a.closeTab()
  b.closeTab()
  b.end()
  resume()
  const c = await page(true, 'next')
  await settle()
  expect(c.el.value).toBe('saved abcde')
  expect(server.state.value.text).toBe('saved abcde')
  c.end()
})
